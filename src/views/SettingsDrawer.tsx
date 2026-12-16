import { useState } from "react";
import { Alert, Button, Drawer, Input, InputNumber, Popconfirm, Select, Space, Switch, Table, Tag } from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import type { RewriteRule } from "@shared/capture";
import { useCaptureStore } from "@/store/useCaptureStore";
import "./SettingsDrawer.scss";

// 调试设置抽屉：抓包范围 / 限速模拟 / 上游代理链 / 断点 / 重写规则
// 所有配置存本地并实时同步给主进程
interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
}

function splitHosts(text: string): string[] {
  return text
    .split(/[\s,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const SettingsDrawer: React.FC<SettingsDrawerProps> = ({ open, onClose }) => {
  const settings = useCaptureStore((s) => s.settings);
  const updateSettings = useCaptureStore((s) => s.updateSettings);
  const [ruleEditing, setRuleEditing] = useState<RewriteRule | null>(null);

  const sync = (patch: Partial<typeof settings>): void => {
    updateSettings(patch);
    const next = { ...settings, ...patch };
    void window.ecap.setScope(next.scope);
    void window.ecap.setThrottle(next.throttle);
    void window.ecap.setUpstreamProxy(next.upstream);
    void window.ecap.setBreakpoints(next.breakpoints);
    void window.ecap.setRewriteRules(next.rewriteRules);
  };

  const applyRule = (): void => {
    if (!ruleEditing) return;
    const rules = settings.rewriteRules.some((r) => r.id === ruleEditing.id)
      ? settings.rewriteRules.map((r) => (r.id === ruleEditing.id ? ruleEditing : r))
      : [...settings.rewriteRules, ruleEditing];
    sync({ rewriteRules: rules });
    setRuleEditing(null);
  };

  return (
    <Drawer title="调试设置" placement="right" width={560} open={open} onClose={onClose}>
      <div className="settings">
        <section className="settings__section">
          <h3>抓包范围</h3>
          <p className="settings__hint">host 后缀匹配（example.com 含子域），留空 = 不过滤。范围外流量照常代理但不记录。</p>
          <div className="settings__row">
            <span>只抓</span>
            <Input.TextArea
              rows={2}
              placeholder="api.example.com, cdn.example.com"
              defaultValue={settings.scope.include.join(", ")}
              key={`inc-${settings.scope.include.join("|")}`}
              onBlur={(e) => sync({ scope: { ...settings.scope, include: splitHosts(e.target.value) } })}
            />
          </div>
          <div className="settings__row">
            <span>排除</span>
            <Input.TextArea
              rows={2}
              placeholder="log.example.com"
              defaultValue={settings.scope.exclude.join(", ")}
              key={`exc-${settings.scope.exclude.join("|")}`}
              onBlur={(e) => sync({ scope: { ...settings.scope, exclude: splitHosts(e.target.value) } })}
            />
          </div>
        </section>

        <section className="settings__section">
          <h3>
            限速模拟 <Switch size="small" checked={settings.throttle.enabled} onChange={(v) => sync({ throttle: { ...settings.throttle, enabled: v } })} />
          </h3>
          <div className="settings__row">
            <span>响应延迟</span>
            <InputNumber
              size="small"
              min={0}
              max={60000}
              addonAfter="ms"
              value={settings.throttle.latencyMs}
              onChange={(v) => sync({ throttle: { ...settings.throttle, latencyMs: v ?? 0 } })}
            />
            <span>带宽上限</span>
            <InputNumber
              size="small"
              min={0}
              max={100000}
              addonAfter="KB/s"
              value={settings.throttle.bandwidthKBps}
              onChange={(v) => sync({ throttle: { ...settings.throttle, bandwidthKBps: v ?? 0 } })}
            />
          </div>
        </section>

        <section className="settings__section">
          <h3>
            上游代理链 <Switch size="small" checked={settings.upstream.enabled} onChange={(v) => sync({ upstream: { ...settings.upstream, enabled: v } })} />
          </h3>
          <p className="settings__hint">经公司/上级代理出网（https/wss 走 CONNECT 隧道；明文 http 自动改写目标；ws 暂不支持）。</p>
          <div className="settings__row">
            <span>上游代理</span>
            <Input
              size="small"
              style={{ width: 180 }}
              placeholder="proxy.corp.com"
              value={settings.upstream.host}
              onChange={(e) => sync({ upstream: { ...settings.upstream, host: e.target.value.trim() } })}
            />
            <InputNumber
              size="small"
              min={1}
              max={65535}
              value={settings.upstream.port}
              onChange={(v) => sync({ upstream: { ...settings.upstream, port: v ?? 8080 } })}
            />
          </div>
        </section>

        <section className="settings__section">
          <h3>
            断点 <Switch size="small" checked={settings.breakpoints.enabled} onChange={(v) => sync({ breakpoints: { ...settings.breakpoints, enabled: v } })} />
          </h3>
          <p className="settings__hint">可选只对指定 host 生效（host 后缀匹配）。</p>
          <Space size={16}>
            <span>
              请求 <Switch size="small" checked={settings.breakpoints.request} onChange={(v) => sync({ breakpoints: { ...settings.breakpoints, request: v } })} />
            </span>
            <span>
              响应 <Switch size="small" checked={settings.breakpoints.response} onChange={(v) => sync({ breakpoints: { ...settings.breakpoints, response: v } })} />
            </span>
            <Input
              size="small"
              style={{ width: 180 }}
              placeholder="host（可选）"
              defaultValue={settings.breakpoints.host}
              onBlur={(e) => sync({ breakpoints: { ...settings.breakpoints, host: e.target.value.trim() || undefined } })}
            />
          </Space>
        </section>

        <section className="settings__section">
          <h3>
            重写规则{" "}
            <Button
              size="small"
              icon={<PlusOutlined />}
              onClick={() =>
                setRuleEditing({
                  id: `r${Date.now().toString(36)}`,
                  enabled: true,
                  action: { type: "replaceBody", value: "" },
                })
              }
            >
              新增
            </Button>
          </h3>
          <Table<RewriteRule>
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={settings.rewriteRules}
            locale={{ emptyText: "暂无规则" }}
            columns={[
              {
                title: "启用",
                width: 60,
                render: (_v, r) => (
                  <Switch
                    size="small"
                    checked={r.enabled}
                    onChange={(v) => sync({ rewriteRules: settings.rewriteRules.map((x) => (x.id === r.id ? { ...x, enabled: v } : x)) })}
                  />
                ),
              },
              {
                title: "匹配",
                render: (_v, r) => (
                  <span className="settings__match">
                    {r.method || "*"} {r.host || "*"}
                    {r.path || "/*"}
                  </span>
                ),
              },
              {
                title: "动作",
                width: 130,
                render: (_v, r) => (
                  <Tag>
                    {r.action.type === "redirect" && "重定向"}
                    {r.action.type === "replaceBody" && "替换 body"}
                    {r.action.type === "replaceStatus" && `改状态码 ${r.action.status ?? ""}`}
                    {r.action.type === "delay" && `延迟 ${r.action.delayMs ?? 0}ms`}
                  </Tag>
                ),
              },
              {
                title: "",
                width: 90,
                render: (_v, r) => (
                  <Space>
                    <Button type="link" size="small" onClick={() => setRuleEditing(r)}>
                      编辑
                    </Button>
                    <Popconfirm title="删除该规则？" onConfirm={() => sync({ rewriteRules: settings.rewriteRules.filter((x) => x.id !== r.id) })}>
                      <Button type="link" size="small" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        </section>

        <Alert type="info" showIcon message="断点/重写/限速即时生效；设置保存在本机浏览器存储中。" />
      </div>

      <Drawer
        title={settings.rewriteRules.some((r) => r.id === ruleEditing?.id) ? "编辑规则" : "新增规则"}
        placement="right"
        width={480}
        open={!!ruleEditing}
        onClose={() => setRuleEditing(null)}
        destroyOnHidden
        footer={
          <Space style={{ float: "right" }}>
            <Button onClick={() => setRuleEditing(null)}>取消</Button>
            <Button type="primary" onClick={applyRule}>
              保存
            </Button>
          </Space>
        }
      >
        {ruleEditing && (
          <div className="settings">
            <div className="settings__row">
              <span>方法</span>
              <Select
                size="small"
                style={{ width: 120 }}
                allowClear
                placeholder="任意"
                value={ruleEditing.method}
                onChange={(v) => setRuleEditing({ ...ruleEditing, method: v })}
                options={["GET", "POST", "PUT", "DELETE", "PATCH"].map((m) => ({ label: m, value: m }))}
              />
            </div>
            <div className="settings__row">
              <span>Host</span>
              <Input
                size="small"
                style={{ width: 240 }}
                placeholder="api.example.com（留空 = 任意）"
                value={ruleEditing.host}
                onChange={(e) => setRuleEditing({ ...ruleEditing, host: e.target.value.trim() || undefined })}
              />
            </div>
            <div className="settings__row">
              <span>路径前缀</span>
              <Input
                size="small"
                style={{ width: 240 }}
                placeholder="/v1/users（留空 = 任意）"
                value={ruleEditing.path}
                onChange={(e) => setRuleEditing({ ...ruleEditing, path: e.target.value || undefined })}
              />
            </div>
            <div className="settings__row">
              <span>动作</span>
              <Select
                size="small"
                style={{ width: 160 }}
                value={ruleEditing.action.type}
                onChange={(v) => setRuleEditing({ ...ruleEditing, action: { type: v } })}
                options={[
                  { label: "重定向路径", value: "redirect" },
                  { label: "替换响应 body", value: "replaceBody" },
                  { label: "替换状态码", value: "replaceStatus" },
                  { label: "延迟响应", value: "delay" },
                ]}
              />
            </div>
            {ruleEditing.action.type === "redirect" && (
              <div className="settings__row">
                <span>新路径</span>
                <Input
                  size="small"
                  style={{ width: 240 }}
                  placeholder="/v2/users?a=1"
                  value={ruleEditing.action.value ?? ""}
                  onChange={(e) => setRuleEditing({ ...ruleEditing, action: { ...ruleEditing.action, value: e.target.value } })}
                />
              </div>
            )}
            {ruleEditing.action.type === "replaceBody" && (
              <div className="settings__row">
                <span>新 body</span>
                <Input.TextArea
                  rows={6}
                  className="breakpoint__mono"
                  value={ruleEditing.action.value ?? ""}
                  onChange={(e) => setRuleEditing({ ...ruleEditing, action: { ...ruleEditing.action, value: e.target.value } })}
                />
              </div>
            )}
            {ruleEditing.action.type === "replaceStatus" && (
              <div className="settings__row">
                <span>状态码</span>
                <InputNumber
                  size="small"
                  min={100}
                  max={599}
                  value={ruleEditing.action.status}
                  onChange={(v) => setRuleEditing({ ...ruleEditing, action: { ...ruleEditing.action, status: v ?? 200 } })}
                />
              </div>
            )}
            {ruleEditing.action.type === "delay" && (
              <div className="settings__row">
                <span>延迟</span>
                <InputNumber
                  size="small"
                  min={0}
                  max={60000}
                  addonAfter="ms"
                  value={ruleEditing.action.delayMs}
                  onChange={(v) => setRuleEditing({ ...ruleEditing, action: { ...ruleEditing.action, delayMs: v ?? 0 } })}
                />
              </div>
            )}
          </div>
        )}
      </Drawer>
    </Drawer>
  );
};

export default SettingsDrawer;
