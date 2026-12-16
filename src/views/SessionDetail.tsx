import { useMemo } from "react";
import { Alert, Button, App as AntApp, Tabs, Tooltip } from "antd";
import { CopyOutlined, DownloadOutlined } from "@ant-design/icons";
import type { CaptureSession } from "@shared/capture";
import {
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

// 会话详情面板：请求/响应/原始
interface SessionDetailProps {
  session: CaptureSession;
}

const HeaderTable: React.FC<{ headers: Record<string, string> }> = ({ headers }) => {
  const rows = Object.entries(headers);
  if (rows.length === 0) return <div className="session-detail__none">（无）</div>;
  return (
    <div className="session-detail__headers">
      {rows.map(([name, value]) => (
        <div key={name} className="session-detail__header-row" onDoubleClick={() => void navigator.clipboard.writeText(`${name}: ${value}`)}>
          <span className="session-detail__header-name">{name}</span>
          <span className="session-detail__header-value">{value}</span>
        </div>
      ))}
    </div>
  );
};

const BodyView: React.FC<{ session: CaptureSession; side: "request" | "response" }> = ({ session, side }) => {
  const { message } = AntApp.useApp();
  const isReq = side === "request";
  const body = isReq ? session.requestBody : session.responseBody;
  const truncated = isReq ? session.requestBodyTruncated : session.responseBodyTruncated;
  const contentType = contentTypeOf(isReq ? session.requestHeaders : session.responseHeaders);
  const kind = bodyKind(contentType, body);
  const size = base64ByteSize(body);

  const displayText = useMemo(() => bodyDisplayText(contentType, body), [contentType, body]);

  const copyBody = (): void => {
    if (displayText === null) return;
    void navigator.clipboard.writeText(displayText).then(() => message.success("已复制 body"));
  };

  if (kind === "empty") {
    return <div className="session-detail__none">（无 body）</div>;
  }

  return (
    <div className="session-detail__body">
      {truncated && (
        <Alert type="warning" showIcon message={`Body 超过 2MB 已截断，仅显示前 2MB`} style={{ marginBottom: 8 }} />
      )}
      <div className="session-detail__body-meta">
        <span>{contentType ?? "unknown"}</span>
        <span>{formatBytes(size)}</span>
        {displayText !== null && (
          <Tooltip title="复制 body">
            <Button type="text" size="small" icon={<CopyOutlined />} onClick={copyBody} />
          </Tooltip>
        )}
        {kind === "binary" && (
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
        )}
      </div>
      {kind === "image" && body && (
        <div className="session-detail__image">
          <img src={`data:${contentType};base64,${body}`} alt="response image" />
        </div>
      )}
      {displayText !== null && (
        <pre className="session-detail__pre">{displayText}</pre>
      )}
      {kind === "binary" && (
        <div className="session-detail__none">二进制内容（{contentType ?? "未知类型"}），可用右上角按钮保存后查看</div>
      )}
    </div>
  );
};

const SessionDetail: React.FC<SessionDetailProps> = ({ session }) => {
  const { message } = AntApp.useApp();
  const statusCls = statusClassOf(session);

  const copyUrl = (): void => {
    void navigator.clipboard.writeText(session.url).then(() => message.success("已复制 URL"));
  };

  const rawRequest = useMemo(() => buildRawRequest(session), [session]);
  const rawResponse = useMemo(() => buildRawResponse(session), [session]);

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
        <Tooltip title="复制 URL">
          <Button type="text" size="small" icon={<CopyOutlined />} onClick={copyUrl} />
        </Tooltip>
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
