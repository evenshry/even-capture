// ============================================================
// 自管 CA 与叶子证书签发（node-forge）
// 替代 http-mitm-proxy 默认签发：其证书缺 Authority Key Identifier，
// OpenSSL 3.x / iOS ATS 会拒收。这里补全 SKI/AKI/SAN 全套扩展。
//
// 性能设计：所有叶子证书复用同一把叶密钥（仅证书按主机签发）。
// forge 的 RSA-2048 密钥生成是纯 JS 同步计算，可达秒级且会阻塞
// 主进程事件循环（卡 UI 和所有代理流量）；签名只有毫秒级。让每个
// 主机各自生成密钥得不偿失，故首启生成一次叶密钥全程复用。
// ============================================================
import { isIP } from "net";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { md as forgeMd, pki } from "node-forge";

const CA_COMMON_NAME = "Even Capture Root CA";
const LEAF_VALID_DAYS = 825;

export interface CaMaterial {
  caDir: string; // 自管 CA 目录
  caPemPath: string; // 对外分发的 CA 根证书
}

interface LeafPems {
  keyPem: string;
  crtPem: string;
  /** 本次调用是否新签发（新签发时已同步落盘） */
  generated: boolean;
}

/** 主机名 → 叶子证书磁盘路径（供 http-mitm-proxy 按文件加载） */
export function leafPaths(caDir: string, hostname: string): { crtPath: string; keyPath: string } {
  const safe = hostname.replace(/[^a-zA-Z0-9.-]/g, "_");
  const leavesDir = path.join(caDir, "leaves");
  return {
    crtPath: path.join(leavesDir, `${safe}.crt.pem`),
    keyPath: path.join(leavesDir, `${safe}.key.pem`),
  };
}

/** 确保自管 CA 与共享叶密钥存在（无则生成），返回根证书路径 */
export function ensureCa(baseCaDir: string): CaMaterial {
  const caDir = path.join(baseCaDir, "even-capture-ca");
  const caPemPath = path.join(caDir, "ca.pem");
  const caKeyPath = path.join(caDir, "ca.key");
  const leafKeyPath = path.join(caDir, "leaf.key.pem");
  const leafPubPath = path.join(caDir, "leaf.pub.pem");
  fs.mkdirSync(caDir, { recursive: true });

  if (!fs.existsSync(caPemPath) || !fs.existsSync(caKeyPath)) {
    const { cert, key } = generateCa();
    fs.writeFileSync(caPemPath, pki.certificateToPem(cert), "utf-8");
    fs.writeFileSync(caKeyPath, pki.privateKeyToPem(key), "utf-8");
  }
  if (!fs.existsSync(leafKeyPath) || !fs.existsSync(leafPubPath)) {
    const leafKeyPair = pki.rsa.generateKeyPair(2048);
    fs.writeFileSync(leafKeyPath, pki.privateKeyToPem(leafKeyPair.privateKey), "utf-8");
    fs.writeFileSync(leafPubPath, pki.publicKeyToPem(leafKeyPair.publicKey), "utf-8");
  }
  return { caDir, caPemPath };
}

/** 生成/复用主机叶子证书，返回 PEM 对（缓存命中零磁盘 IO） */
export function getLeafPems(caDir: string, hostname: string): LeafPems {
  const memoryHit = leafMemoryCache.get(hostname);
  if (memoryHit && memoryHit.notAfter > Date.now() + 24 * 3600 * 1000) {
    return { keyPem: memoryHit.keyPem, crtPem: memoryHit.crtPem, generated: false };
  }

  const { crtPath, keyPath } = leafPaths(caDir, hostname);
  if (fs.existsSync(crtPath) && fs.existsSync(keyPath)) {
    // 校验证书是否仍匹配主机名且未过期，不匹配则重签
    try {
      const cert = pki.certificateFromPem(fs.readFileSync(crtPath, "utf-8"));
      const notAfter = cert.validity.notAfter.getTime();
      const matches = cert.subject.getField("CN")?.value === hostname;
      if (matches && notAfter > Date.now() + 24 * 3600 * 1000) {
        const keyPem = fs.readFileSync(keyPath, "utf-8");
        const crtPem = fs.readFileSync(crtPath, "utf-8");
        leafMemoryCache.set(hostname, { keyPem, crtPem, notAfter });
        return { keyPem, crtPem, generated: false };
      }
    } catch {
      /* 解析失败走重签 */
    }
  }

  const { cert, key } = generateLeaf(caDir, hostname);
  const crtPem = pki.certificateToPem(cert);
  const keyPem = pki.privateKeyToPem(key);
  fs.mkdirSync(path.dirname(crtPath), { recursive: true });
  fs.writeFileSync(crtPath, crtPem, "utf-8");
  fs.writeFileSync(keyPath, keyPem, "utf-8");
  leafMemoryCache.set(hostname, { keyPem, crtPem, notAfter: cert.validity.notAfter.getTime() });
  return { keyPem, crtPem, generated: true };
}

// —— 内部 ——

/** 叶子证书内存缓存：命中后免磁盘读 + 免 forge 证书解析 */
const leafMemoryCache = new Map<string, { keyPem: string; crtPem: string; notAfter: number }>();

function generateCa(): { cert: pki.Certificate; key: pki.PrivateKey } {
  const keyPair = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keyPair.publicKey;
  cert.serialNumber = randomSerial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 3650 * 24 * 3600 * 1000);
  cert.setSubject([{ name: "commonName", value: CA_COMMON_NAME }, { name: "organizationName", value: "Even Capture" }]);
  cert.setIssuer(cert.subject.attributes);

  const ski = keyIdentifier(cert.publicKey);
  // 必须走 setExtensions：forge 会在这里补全各扩展的 value（直接赋值 extensions 不会）
  cert.setExtensions([
    { id: "2.5.29.19", name: "basicConstraints", critical: true, cA: true },
    { id: "2.5.29.15", name: "keyUsage", critical: true, keyCertSign: true, cRLSign: true },
    { id: "2.5.29.14", name: "subjectKeyIdentifier", keyIdentifier: ski },
    { id: "2.5.29.35", name: "authorityKeyIdentifier", keyIdentifier: ski },
  ]);
  cert.sign(keyPair.privateKey, forgeMd.sha256.create());
  return { cert, key: keyPair.privateKey };
}

function generateLeaf(caDir: string, hostname: string): { cert: pki.Certificate; key: pki.PrivateKey } {
  // caDir 即 even-capture-ca 目录（getLeafPems 的入参），CA 与共享叶密钥都在其根下
  const caCert = pki.certificateFromPem(fs.readFileSync(path.join(caDir, "ca.pem"), "utf-8"));
  const caKey = pki.privateKeyFromPem(fs.readFileSync(path.join(caDir, "ca.key"), "utf-8"));
  const leafKey = pki.privateKeyFromPem(fs.readFileSync(path.join(caDir, "leaf.key.pem"), "utf-8"));
  const leafPub = pki.publicKeyFromPem(fs.readFileSync(path.join(caDir, "leaf.pub.pem"), "utf-8"));

  const cert = pki.createCertificate();
  cert.publicKey = leafPub;
  cert.serialNumber = randomSerial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(Date.now() + LEAF_VALID_DAYS * 24 * 3600 * 1000);
  cert.setSubject([{ name: "commonName", value: hostname }]);
  cert.setIssuer(caCert.subject.attributes);

  const ski = keyIdentifier(leafPub);
  const aki = keyIdentifier(caCert.publicKey);
  cert.setExtensions([
    { id: "2.5.29.19", name: "basicConstraints", critical: true, cA: false },
    { id: "2.5.29.15", name: "keyUsage", critical: true, digitalSignature: true, keyEncipherment: true },
    { id: "2.5.29.37", name: "extKeyUsage", serverAuth: true, clientAuth: true },
    { id: "2.5.29.17", name: "subjectAltName", altNames: [sanAltName(hostname)] },
    { id: "2.5.29.14", name: "subjectKeyIdentifier", keyIdentifier: ski },
    // 关键扩展：OpenSSL 3.x 链校验必查 Authority Key Identifier
    { id: "2.5.29.35", name: "authorityKeyIdentifier", keyIdentifier: aki },
  ]);
  cert.sign(caKey, forgeMd.sha256.create());
  return { cert, key: leafKey };
}

/** host[:port] → SAN 条目：IP 用 type 7，域名/通配符用 type 2 */
function sanAltName(hostname: string): { type: 2; value: string } | { type: 7; ip: string } {
  let host = hostname;
  // [::1]:8080 → ::1（IPv6 在 Host/SNI 里带方括号）
  const bracketed = /^\[(.+)\](?::\d+)?$/.exec(host);
  if (bracketed) {
    host = bracketed[1];
  } else if (!isIP(host)) {
    // host:port（IPv4 / 域名）去掉端口
    const colon = host.lastIndexOf(":");
    if (colon > -1) host = host.slice(0, colon);
  }
  if (isIP(host)) return { type: 7, ip: host };
  return { type: 2, value: host };
}

/** 4096bit 内随机十六进制序列号 */
function randomSerial(): string {
  return crypto.randomBytes(16).toString("hex");
}

/** 公钥 SHA-1 指纹的原始字节（SKI/AKI 共用） */
function keyIdentifier(publicKey: pki.PublicKey): string {
  return pki.getPublicKeyFingerprint(publicKey, {
    md: forgeMd.sha1.create(),
    encoding: "binary",
  });
}
