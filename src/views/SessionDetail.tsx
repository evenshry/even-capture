import { useMemo, useState } from "react";
import { Alert, App as AntApp, Button, Dropdown, Input, Segmented, Space, Tabs, Tooltip } from "antd";
import { CopyOutlined, DownloadOutlined, RedoOutlined, SearchOutlined } from "@ant-design/icons";
import type { CaptureSession, WsFrame } from "@shared/capture";
import JsonTree from "@/components/JsonTree";
import { buildCurl } from "@/utils/curl";
import {
  base64ToText,
  base64ByteSize,
  bodyDisplayText,
  bodyKind,
  contentTypeOf,
  formatBytes,
  formatDuration,
  formatTime,
  methodClassOf,
} from "@/utils/format";
import { statusClassOf } from "@/utils/filters";
import "./SessionDetail.scss";

// 会话详情面板：请求/响应（JSON 树/查找/hex）/WS 消息/原始报文
interface SessionDetailProps {
  session: CaptureSession;
}

const HEX_VIEW_BYTES = 4096;

const HeaderTable: React.FC<{ headers: Record<string, string> }> = ({ headers }) => {
  const rows = Object.entries(headers);
  if (rows.length === 0) return <div className="session-detail__none">（无）</div>;
  return (
    <div className="session-detail__headers">
      {rows.map(([name, value]) => (
        <div
          key={name}
          className="session-detail__header-row"
          onDoubleClick={() => void navigator.clipboard.writeText(`${name}: ${value}`)}
        >
          <span className="session-detail__header-name">{name}</span>
          <span className="session-detail__header-value">{value}</span>
        </div>
      ))}
    </div>
  );
};

/** 文本查找高亮：按关键字切分并包 <mark> */
const HighlightedText: React.FC<{ text: string; keyword: string }> = ({ text, keyword }) => {
  if (!keyword.trim()) return <>{text}</>;
  const kw = keyword.trim();
  const parts: React.ReactNode[] = [];
  const lower = text.toLowerCase();
  const kwLower = kw.toLowerCase();
  let pos = 0;
  let idx = lower.indexOf(kwLower);
  let i = 0;
  while (idx > -1 && i < 500) {
    if (idx > pos) parts.push(text.slice(pos, idx));
    parts.push(<mark key={`${idx}-${i}`}>{text.slice(idx, idx + kw.length)}</mark>);
    pos = idx + kw.length;
    idx = lower.indexOf(kwLower, pos);
    i++;
  }
  parts.push(text.slice(pos));
  return <>{parts}</>;
};

const BodyView: React.FC<{ session: CaptureSession; side: "request" | "response" }> = ({ session, side }) => {
  const { message } = AntApp.useApp();
  const isReq = side === "request";
  const body = isReq ? session.requestBody : session.responseBody;
  const truncated = isReq ? session.requestBodyTruncated : session.responseBodyTruncated;
  const contentType = contentTypeOf(isReq ? session.requestHeaders : session.responseHeaders);
  const kind = bodyKind(contentType, body);
  const size = base64ByteSize(body);
  const [search, setSearch] = useState("");
  const [jsonMode, setJsonMode] = useState<"tree" | "text">("tree");
  const [hexMode, setHexMode] = useState(false);

  const displayText = useMemo(() => bodyDisplayText(contentType, body), [contentType, body]);
  const isJson = kind === "json";

  const copyBody = (): void => {
    if (displayText === null) return;
    void navigator.clipboard.writeText(displayText).then(() => message.success("已复制 body"));
  };

  const hexDump = useMemo(() => {
    if (!body || !hexMode) return null;
    const bin = atob(body.slice(0, Math.ceil((HEX_VIEW_BYTES * 4) / 3)));
    const lines: string[] = [];
    for (let i = 0; i < Math.min(bin.length, HEX_VIEW_BYTES); i += 16) {
      const slice = bin.slice(i, i + 16);
      const hex = Array.from(slice)
        .map((c) => c.charCodeAt(0).toString(16).padStart(2, "0"))
        .join(" ")
        .padEnd(47, " ");
      const ascii = Array.from(slice)
        .map((c) => (c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) < 0x7f ? c : "."))
        .join("");
      lines.push(`${i.toString(16).padStart(8, "0")}  ${hex}  ${ascii}`);
    }
    return lines.join("\n");
  }, [body, hexMode]);

  if (kind === "empty") {
    return <div className="session-detail__none">（无 body）</div>;
  }

  return (
    <div className="session-detail__body">
      {truncated && (
        <Alert type="warning" showIcon message="Body 超过 2MB 已截断，仅显示前 2MB" style={{ marginBottom: 8 }} />
      )}
      <div className="session-detail__body-meta">
        <span>{contentType ?? "unknown"}</span>
        <span>{formatBytes(size)}</span>
        {isJson && (
          <Segmented
            size="small"
            value={jsonMode}
            onChange={(v) => setJsonMode(v as "tree" | "text")}
            options={[
              { label: "树", value: "tree" },
              { label: "文本", value: "text" },
            ]}
          />
        )}
        {kind === "binary" && (
          <Segmented
            size="small"
            value={hexMode ? "hex" : "none"}
            onChange={(v) => setHexMode(v === "hex")}
            options={[
              { label: "摘要", value: "none" },
              { label: "HEX", value: "hex" },
            ]}
          />
        )}
        <span className="session-detail__body-search">
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="查找（预览前 2MB）"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 160 }}
          />
        </span>
        {displayText !== null && (
          <Tooltip title="复制 body">
            <Button type="text" size="small" icon={<CopyOutlined />} onClick={copyBody} />
          </Tooltip>
        )}
        <Tooltip title="保存 body 到文件">
          <Button
            type="text"
            size="small"
            icon={<DownloadOutlined />}
            onClick={() => {
              if (!body) return;
              const ext = (contentType?.split("/")[1] ?? "bin").split(";")[0];
              void window.ecap.saveBinary(`body.${ext}`, body);
            }}
          />
        </Tooltip>
      </div>

      {kind === "image" && body && (
        <div className="session-detail__image">
          {/* antd Image 自带点击放大预览 */}
          <img
            src={`data:${contentType};base64,${body}`}
            alt="response image"
            onClick={() => {
              // 交给浏览器级预览：新窗口打开 data URL
              const w = window.open();
              if (w) {
                w.document.write(`<img src="data:${contentType};base64,${body}" style="max-width:100%">`);
                w.document.title = "Even Capture 图片预览";
              }
            }}
          />
          <span className="session-detail__image-hint">点击图片在新窗口放大查看</span>
        </div>
      )}

      {kind === "binary" && !hexMode && (
        <div className="session-detail__none">二进制内容（{contentType ?? "未知类型"}），可切换 HEX 预览或保存后查看</div>
      )}
      {kind === "binary" && hexMode && (
        <pre className="session-detail__pre session-detail__pre--hex">{hexDump}</pre>
      )}

      {displayText !== null && (
        isJson && jsonMode === "tree" ? (
          <JsonTree text={displayText} filter={search} />
        ) : (
          <pre className="session-detail__pre">
            <HighlightedText text={displayText} keyword={search} />
          </pre>
        )
      )}
    </div>
  );
};

const WsFramesView: React.FC<{ frames: WsFrame[] }> = ({ frames }) => {
  if (frames.length === 0) return <div className="session-detail__none">（暂无消息帧）</div>;
  return (
    <div className="session-detail__ws">
      {frames.map((f, i) => {
        const text = base64ToText(f.data);
        return (
          <div key={i} className={`session-detail__ws-frame is-${f.dir}`}>
            <span className="session-detail__ws-dir">{f.dir === "c2s" ? "↑ 发送" : "↓ 接收"}</span>
            <span className="session-detail__ws-time">{formatTime(f.at)}</span>
            <pre className="session-detail__ws-body">
              {text === null ? `（二进制 ${base64ByteSize(f.data)} 字节）` : text}
            </pre>
          </div>
        );
      })}
    </div>
  );
};

const SessionDetail: React.FC<SessionDetailProps> = ({ session }) => {
  const { message } = AntApp.useApp();
  const statusCls = statusClassOf(session);
  const [replaying, setReplaying] = useState(false);

  const copyUrl = (): void => {
    void navigator.clipboard.writeText(session.url).then(() => message.success("已复制 URL"));
  };

  const copyCurl = (): void => {
    void navigator.clipboard.writeText(buildCurl(session)).then(() => message.success("已复制 cURL"));
  };

  const replay = (): void => {
    setReplaying(true);
    void window.ecap
      .replay(session)
      .then((r) => (r.ok ? message.success(r.detail) : message.error(r.detail)))
      .finally(() => setReplaying(false));
  };

  const rawRequest = useMemo(() => buildRawRequest(session), [session]);
  const rawResponse = useMemo(() => buildRawResponse(session), [session]);

  const actionItems = [
    { key: "curl", label: "复制为 cURL" },
    { key: "url", label: "复制 URL" },
    { type: "divider" as const },
    { key: "replay", label: "重放请求" },
  ];

  const onAction = ({ key }: { key: string }): void => {
    if (key === "curl") copyCurl();
    if (key === "url") copyUrl();
    if (key === "replay") replay();
  };

  const items = [
    {
      key: "request",
      label: "请求",
      children: (
        <div className="session-detail__pane">
          <HeaderTable headers={session.requestHeaders} />
          <BodyView session={session} side="request" />
        </div>
      ),
    },
    {
      key: "response",
      label: "响应",
      children: (
        <div className="session-detail__pane">
          <HeaderTable headers={session.responseHeaders} />
          <BodyView session={session} side="response" />
        </div>
      ),
    },
    ...(session.wsFrames
      ? [
          {
            key: "ws",
            label: `WS 消息${session.wsFrames.length > 0 ? ` (${session.wsFrames.length})` : ""}`,
            children: (
              <div className="session-detail__pane">
                <WsFramesView frames={session.wsFrames} />
              </div>
            ),
          },
        ]
      : []),
    {
      key: "raw",
      label: "原始报文",
      children: (
        <div className="session-detail__pane">
          <div className="session-detail__raw-block">{rawRequest}</div>
          {session.responseStatus !== null && <div className="session-detail__raw-block">{rawResponse}</div>}
        </div>
      ),
    },
  ];

  return (
    <aside className="session-detail">
      <div className="session-detail__head">
        <span className={`cap-method ${methodClassOf(session.method)}`}>{session.method}</span>
        <Tooltip title={session.url}>
          <span className="session-detail__url">{session.url}</span>
        </Tooltip>
        <Space size={0}>
          <Tooltip title="复制 URL">
            <Button type="text" size="small" icon={<CopyOutlined />} onClick={copyUrl} />
          </Tooltip>
          <Dropdown
            menu={{ items: actionItems, onClick: onAction }}
            trigger={["click"]}
          >
            <Button type="text" size="small" icon={<RedoOutlined />} loading={replaying} />
          </Dropdown>
        </Space>
      </div>
      <div className="session-detail__meta">
        <span className={`cap-status s-${statusCls}`}>{session.error ? "ERR" : session.responseStatus ?? "…"}</span>
        <span>{formatTime(session.startedAt)}</span>
        <span>{formatDuration(session.durationMs)}</span>
        {session.clientIP && <span>来自 {session.clientIP}</span>}
        {session.error && <span className="session-detail__error">⚠ {session.error}</span>}
      </div>
      <Tabs size="small" items={items} className="session-detail__tabs" />
    </aside>
  );
};

function buildRawRequest(s: CaptureSession): string {
  try {
    const url = new URL(s.url);
    const lines = [`${s.method} ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`];
    for (const [k, v] of Object.entries(s.requestHeaders)) {
      if (k.toLowerCase() === "host") continue;
      lines.push(`${k}: ${v}`);
    }
    if (s.requestBody) {
      const text = bodyDisplayText(contentTypeOf(s.requestHeaders), s.requestBody);
      lines.push("", text ?? `（二进制 body，${formatBytes(base64ByteSize(s.requestBody))}）`);
    }
    return lines.join("\n");
  } catch {
    return `${s.method} ${s.url}`;
  }
}

function buildRawResponse(s: CaptureSession): string {
  const lines = [`HTTP/1.1 ${s.responseStatus ?? ""} ${s.responseStatusText ?? ""}`];
  for (const [k, v] of Object.entries(s.responseHeaders)) {
    lines.push(`${k}: ${v}`);
  }
  if (s.responseBody) {
    const text = bodyDisplayText(contentTypeOf(s.responseHeaders), s.responseBody);
    lines.push("", text ?? `（二进制 body，${formatBytes(base64ByteSize(s.responseBody))}）`);
  }
  return lines.join("\n");
}

export default SessionDetail;
