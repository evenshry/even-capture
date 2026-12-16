import { useEffect, useMemo, useState } from "react";
import { Alert, App as AntApp, Button, Drawer, Segmented, Spin } from "antd";
import { QrcodeOutlined } from "@ant-design/icons";
import QRCode from "qrcode";
import { useCaptureStore } from "@/store/useCaptureStore";
import "./OnboardingDrawer.scss";

// 证书引导抽屉 —— 抓包工具 80% 的体验在这一步
interface OnboardingDrawerProps {
  open: boolean;
  onClose: () => void;
}

type Platform = "ios" | "android" | "desktop";

const OnboardingDrawer: React.FC<OnboardingDrawerProps> = ({ open, onClose }) => {
  const { message } = AntApp.useApp();
  const status = useCaptureStore((s) => s.status);
  const sessions = useCaptureStore((s) => s.sessions);
  const [platform, setPlatform] = useState<Platform>("ios");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const host = status?.lanAddresses[0] ?? null;
  const portalUrl = useMemo(
    () => (host && status ? `http://${host}:${status.portalPort}/` : null),
    [host, status],
  );

  useEffect(() => {
    if (!open || !portalUrl) return;
    void QRCode.toDataURL(portalUrl, { width: 240, margin: 1, color: { dark: "#1a1d21", light: "#ffffff" } }).then(
      setQrDataUrl,
    );
  }, [open, portalUrl]);

  const copy = (text: string, tip = "已复制"): void => {
    void navigator.clipboard.writeText(text).then(() => message.success(tip));
  };

  return (
    <Drawer
      title={
        <span className="onboarding__title">
          <QrcodeOutlined /> 证书与连接引导
        </span>
      }
      placement="right"
      width={520}
      open={open}
      onClose={onClose}
      destroyOnHidden={false}
    >
      <div className="onboarding">
        {!status?.running && (
          <Alert
            type="warning"
            showIcon
            message="代理未在监听"
            description="请先点击顶部「开启监听」开始抓包，再按以下步骤配置证书与代理"
            style={{ marginBottom: 16 }}
          />
        )}

        <section className="onboarding__section">
          <h3>① 扫码进入引导页（手机）</h3>
          <p>手机与电脑连同一个 Wi-Fi，用相机/浏览器扫码：</p>
          <div className="onboarding__qr">
            {qrDataUrl ? <img src={qrDataUrl} alt="证书下载二维码" /> : <Spin />}
          </div>
          {portalUrl && (
            <p className="onboarding__link">
              {portalUrl}
              <Button type="link" size="small" onClick={() => copy(portalUrl)}>
                复制
              </Button>
            </p>
          )}
        </section>

        <section className="onboarding__section">
          <h3>② 代理参数</h3>
          <div className="onboarding__params">
            <div className="onboarding__param">
              <span>服务器</span>
              <code>{host ?? "检测中…"}</code>
              {host && (
                <Button type="text" size="small" onClick={() => copy(host)}>
                  复制
                </Button>
              )}
            </div>
            <div className="onboarding__param">
              <span>端口</span>
              <code>{status?.port ?? "-"}</code>
              {status && (
                <Button type="text" size="small" onClick={() => copy(String(status.port))}>
                  复制
                </Button>
              )}
            </div>
          </div>
        </section>

        <section className="onboarding__section">
          <h3>③ 分平台步骤</h3>
          <Segmented
            block
            value={platform}
            onChange={(v) => setPlatform(v as Platform)}
            options={[
              { label: "iPhone / iPad", value: "ios" },
              { label: "Android", value: "android" },
              { label: "电脑", value: "desktop" },
            ]}
          />
          <ol className="onboarding__steps">
            {platform === "ios" && (
              <>
                <li>
                  Safari 打开上面的引导页，点「下载并安装 CA 证书」，在弹出的「已下载描述文件」提示中确认安装
                  （设置 → 已下载的描述文件里也能看到）。
                </li>
                <li>
                  <strong>关键一步，漏了等于没装：</strong>
                  设置 → 通用 → 关于本机 → <strong>证书信任设置</strong>，把「Even Capture」的开关打开。
                </li>
                <li>设置 → Wi-Fi → 当前网络右侧 ⓘ → 配置代理 → 手动：填上面的服务器与端口。</li>
                <li>打开任意 APP 发请求，回到主界面看会话流。</li>
                <li>
                  <strong>装完仍报 <code>ERR_CERT_AUTHORITY_INVALID</code>？</strong>
                  按顺序检查：① 证书信任设置的开关是否真的打开（这是最容易漏的一步）；② 开关打开后
                  Safari 先访问任意 https 网站验证，Safari 正常而个别 APP 报错的话，是该 APP 做了
                  SSL Pinning（会话里会标注「疑似 SSL Pinning」），需要越狱或 Frida 绕过；③ 证书过期
                  或重新安装后，删掉旧描述文件再装新的。
                </li>
              </>
            )}
            {platform === "android" && (
              <>
                <li>浏览器打开引导页，下载 ca.pem。</li>
                <li>设置 → 安全 → 更多安全设置 → 加密与凭据 → 安装证书 → CA 证书（不同机型入口名称略有差异），选择下载的文件安装。</li>
                <li>Wi-Fi → 长按当前网络 → 修改网络 → 高级 → 代理 → 手动：填上面的服务器与端口。</li>
                <li>
                  <Alert
                    type="warning"
                    showIcon
                    message="Android 7.0+ 的限制"
                    description="应用默认只信任系统证书，不信任用户安装的 CA——很多 APP 会因此抓不到明文（连接直通）。这是系统安全策略，除非设备已 root 或 APP 自身声明信任用户证书，否则无法绕过。"
                    style={{ marginTop: 4 }}
                  />
                </li>
              </>
            )}
            {platform === "desktop" && (
              <>
                <li>
                  最省事：直接用主界面右上角的「系统代理」开关，一键接管/恢复（关闭时会自动还原你之前的设置）。
                </li>
                <li>手动方式：系统设置 → 网络 → 代理，HTTP 与 HTTPS 代理都填上面的服务器与端口。</li>
                <li>
                  <strong>首次抓 HTTPS 必须先信任 CA 证书</strong>，否则浏览器报 <code>ERR_CERT_AUTHORITY_INVALID</code>。
                  macOS 安装步骤：
                </li>
              </>
            )}
            {platform === "desktop" && (
              <ol className="onboarding__substeps">
                <li>
                  打开证书文件：
                  <Button type="link" size="small" style={{ padding: 0 }} onClick={() => void window.ecap.revealCert()}>
                    在访达中定位 ca.pem
                  </Button>
                  （或手机扫码到引导页下载）。
                </li>
                <li>双击 ca.pem → 弹出「钥匙串访问」导入框 → 目标钥匙串选「登录」→ 点「添加」。</li>
                <li>
                  在钥匙串访问的「登录 → 证书」里找到 <code>Even Capture CA</code>（或 even-capture-ca），
                  双击打开 → 展开「信任」→「使用此证书时」选 <strong>始终信任</strong> → 关闭窗口时输入开机密码确认。
                </li>
                <li>
                  <strong>完全退出浏览器</strong>再重新打开（Chrome/Edge 要 Cmd+Q 退出整个应用，只关窗口不会生效）。
                </li>
                <li>
                  验证：访问任意 https 网站不再报证书错误即成功；个别 APP 仍报错 → 该 APP 做了
                  SSL Pinning（会话里会标注「疑似 SSL Pinning」）。
                </li>
              </ol>
            )}
            {platform === "desktop" && (
              <>
                <li>
                  Windows：双击 ca.pem → 「安装证书」→ 存储位置选「当前用户」→「将所有的证书都放入下列存储」→
                  浏览选择「受信任的根证书颁发机构」→ 完成，然后同样重启浏览器。
                </li>
              </>
            )}
          </ol>
        </section>

        <section className="onboarding__section">
          <h3>④ 连通性检查</h3>
          {(status?.clients?.length ?? 0) > 0 ? (
            <Alert
              type="success"
              showIcon
              message="已有设备连上代理"
              description={
                <ul style={{ paddingLeft: 18, margin: 0 }}>
                  {status!.clients.slice(0, 6).map((c) => (
                    <li key={c.ip}>
                      {c.ip}
                      {c.source === "portal" ? "（访问过引导页）" : "（有抓包流量）"}
                      {sessions.length > 0 && ` · 共 ${sessions.length} 条会话`}
                    </li>
                  ))}
                </ul>
              }
              style={{ marginBottom: 12 }}
            />
          ) : (
            <p className="onboarding__hint">
              在手机浏览器打开 <code>{portalUrl ?? "引导页"}</code>，若页面能打开且下方显示"已捕获会话"，代理即已生效。
            </p>
          )}
          {sessions.length > 0 ? (
            <Alert type="success" showIcon message={`已捕获 ${sessions.length} 条会话，抓包工作正常`} />
          ) : (
            <Alert
              type="info"
              showIcon
              message="还没有流量进来"
              description={
                <ul style={{ paddingLeft: 18, margin: 0 }}>
                  <li>手机和电脑是否在同一 Wi-Fi（路由器的「AP 隔离」会挡掉）</li>
                  <li>代理是否已设置为手动模式且端口无误</li>
                  <li>是否装了证书并（iOS）打开了信任开关</li>
                  <li>电脑防火墙是否放行了本应用</li>
                </ul>
              }
            />
          )}
        </section>
      </div>
    </Drawer>
  );
};

export default OnboardingDrawer;
