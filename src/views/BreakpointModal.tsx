import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Input, Modal, Space, Tag } from "antd";
import type { BreakpointHold } from "@shared/capture";
import { base64ToText, textToBase64 } from "@/utils/format";
import "./SettingsDrawer.scss";

// 断点裁决：挂起的请求/响应在此查看、改包后放行或中止
interface BreakpointModalProps {
  hold: BreakpointHold | null;
  onClose: () => void;
}

const BODY_EDIT_LIMIT = 200 * 1024; // 超过此大小的 body 不支持在线编辑

function headersToText(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function textToHeaders(text: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(":");
    if (idx <= 0) return null; // 存在无法解析的行，视为无效
    out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

const BreakpointModal: React.FC<BreakpointModalProps> = ({ hold, onClose }) => {
  const [headersText, setHeadersText] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [statusText, setStatusText] = useState("");
  const [bodyIsBase64, setBodyIsBase64] = useState(false);
  const [bodyEdited, setBodyEdited] = useState(false);

  const isResponse = hold?.phase === "response";
  const originalBodyB64 = isResponse ? hold?.responseBodyB64 : hold?.requestBodyB64;

  useEffect(() => {
    if (!hold) return;
    const headers = isResponse ? hold.responseHeaders : hold.requestHeaders;
    setHeadersText(headersToText(headers));
    const b64 = isResponse ? hold.responseBodyB64 : hold.requestBodyB64;
    const text = b64 ? base64ToText(b64) : null;
    setBodyIsBase64(text === null);
    setBodyText(text ?? b64 ?? "");
    setStatusText(isResponse ? String(hold.responseStatus ?? "") : "");
    setBodyEdited(false);
  }, [hold, isResponse]);

  const bodyTooLarge = useMemo(
    () => !!originalBodyB64 && originalBodyB64.length > BODY_EDIT_LIMIT,
    [originalBodyB64],
  );

  if (!hold) return null;

  const release = (apply: boolean): void => {
    if (!apply) {
      void window.ecap.releaseBreakpoint({ id: hold.id, action: "resume" });
      onClose();
      return;
    }
    const headers = textToHeaders(headersText);
    if (headers === null) return;
    const payload: Parameters<typeof window.ecap.releaseBreakpoint>[0] = {
      id: hold.id,
      action: "resume",
      headers,
    };
    if (isResponse && statusText.trim()) {
      const status = Number.parseInt(statusText, 10);
      if (!Number.isNaN(status)) payload.status = status;
    }
    if (!bodyTooLarge && bodyEdited) {
      payload.bodyB64 = bodyIsBase64 ? bodyText : textToBase64(bodyText);
    }
    void window.ecap.releaseBreakpoint(payload);
    onClose();
  };

  const abort = (): void => {
    void window.ecap.releaseBreakpoint({ id: hold.id, action: "abort" });
    onClose();
  };

  return (
    <Modal
      open
      title={
        <Space>
          <Tag color={isResponse ? "orange" : "blue"}>{isResponse ? "响应断点" : "请求断点"}</Tag>
          <span className="breakpoint__url">{hold.session.method} {hold.session.url}</span>
        </Space>
      }
      width={720}
      onCancel={() => release(false)}
      footer={
        <Space>
          <Button danger onClick={abort}>
            中止连接
          </Button>
          <Button onClick={() => release(false)}>放行（原样）</Button>
          <Button type="primary" onClick={() => release(true)}>
            放行（应用修改）
          </Button>
        </Space>
      }
    >
      <div className="breakpoint">
        {bodyTooLarge && (
          <Alert type="info" showIcon message="body 过大，不支持在线编辑，放行时保留原始内容" style={{ marginBottom: 12 }} />
        )}
        {isResponse && (
          <div className="breakpoint__field">
            <span className="breakpoint__label">状态码</span>
            <Input
              size="small"
              style={{ width: 120 }}
              value={statusText}
              onChange={(e) => setStatusText(e.target.value)}
              placeholder={String(hold.responseStatus ?? "")}
            />
          </div>
        )}
        <div className="breakpoint__field">
          <span className="breakpoint__label">Headers（name: value，每行一条）</span>
          <Input.TextArea
            rows={5}
            value={headersText}
            onChange={(e) => setHeadersText(e.target.value)}
            className="breakpoint__mono"
          />
        </div>
        <div className="breakpoint__field">
          <span className="breakpoint__label">
            Body{bodyIsBase64 ? "（二进制，按 base64 编辑）" : ""}
            {!bodyTooLarge && (
              <Button
                type="link"
                size="small"
                onClick={() => setBodyEdited(true)}
                style={{ padding: 0, marginLeft: 8 }}
              >
                标记为已修改
              </Button>
            )}
          </span>
          <Input.TextArea
            rows={8}
            value={bodyText}
            onChange={(e) => {
              setBodyText(e.target.value);
              setBodyEdited(true);
            }}
            className="breakpoint__mono"
            disabled={bodyTooLarge}
          />
        </div>
      </div>
    </Modal>
  );
};

export default BreakpointModal;
