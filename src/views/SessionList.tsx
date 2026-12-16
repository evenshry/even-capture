import { useEffect, useRef, useState } from "react";
import { App as AntApp, Button, Dropdown, Empty, Input, Popover, Select, Space, Switch, Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { InputRef, MenuProps } from "antd";
import {
  CopyOutlined,
  FilterOutlined,
  RedoOutlined,
  SearchOutlined,
  VerticalAlignBottomOutlined,
} from "@ant-design/icons";
import type { CaptureSession } from "@shared/capture";
import { useCaptureStore, type StatusFilter } from "@/store/useCaptureStore";
import { useFilteredSessions } from "@/hooks/useFilteredSessions";
import { statusClassOf } from "@/utils/filters";
import { buildCurl } from "@/utils/curl";
import { contentTypeOf, formatBytes, formatDuration, formatTime, methodClassOf, base64ByteSize } from "@/utils/format";
import "./SessionList.scss";

const STATUS_LABEL: Record<ReturnType<typeof statusClassOf>, string> = {
  pending: "…",
  success: "",
  redirect: "",
  clientError: "",
  serverError: "",
  error: "ERR",
};

/** 方法筛选固定集合（不随流量动态生成，抓包前也能筛） */
const METHOD_OPTIONS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "CONNECT"];

// 会话列表面板
const SessionList: React.FC = () => {
  const { message } = AntApp.useApp();
  const select = useCaptureStore((s) => s.select);
  const selectedId = useCaptureStore((s) => s.selectedId);
  const query = useCaptureStore((s) => s.query);
  const setQuery = useCaptureStore((s) => s.setQuery);
  const filterMethod = useCaptureStore((s) => s.filterMethod);
  const setFilterMethod = useCaptureStore((s) => s.setFilterMethod);
  const filterStatus = useCaptureStore((s) => s.filterStatus);
  const setFilterStatus = useCaptureStore((s) => s.setFilterStatus);
  const stats = useCaptureStore((s) => s.stats);
  const paused = useCaptureStore((s) => s.paused);
  const settings = useCaptureStore((s) => s.settings);
  const updateSettings = useCaptureStore((s) => s.updateSettings);
  const hideHost = useCaptureStore((s) => s.hideHost);
  const savePreset = useCaptureStore((s) => s.savePreset);
  const deletePreset = useCaptureStore((s) => s.deletePreset);
  const sessions = useCaptureStore((s) => s.sessions);
  const filtered = useFilteredSessions();

  const [follow, setFollow] = useState(true);
  const [menu, setMenu] = useState<{ x: number; y: number; session: CaptureSession } | null>(null);
  const [presetName, setPresetName] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<InputRef | null>(null);

  // 跟随最新：新会话到达时滚到底部；用户向上滚动则自动暂停跟随
  useEffect(() => {
    const el = scrollRef.current?.querySelector(".ant-table-body") as HTMLElement | null;
    if (!el) return;
    if (follow) el.scrollTop = el.scrollHeight;
  }, [filtered.length, follow]);

  useEffect(() => {
    const el = scrollRef.current?.querySelector(".ant-table-body") as HTMLElement | null;
    if (!el) return;
    const onScroll = (): void => {
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
      setFollow(atBottom);
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, [sessions.length]);

  // 全局快捷键：Cmd/Ctrl+K 聚焦搜索
  useEffect(() => {
    const onFocusSearch = (): void => {
      searchRef.current?.input?.focus();
      searchRef.current?.input?.select();
    };
    window.addEventListener("ecap:focus-search", onFocusSearch);
    return () => window.removeEventListener("ecap:focus-search", onFocusSearch);
  }, []);

  const scrollToEnd = (): void => {
    const el = scrollRef.current?.querySelector(".ant-table-body") as HTMLElement | null;
    if (el) el.scrollTop = el.scrollHeight;
    setFollow(true);
  };

  const contextMenuItems = (s: CaptureSession): MenuProps["items"] => [
    { key: "copyUrl", icon: <CopyOutlined />, label: "复制 URL" },
    { key: "copyPath", label: "复制路径" },
    { key: "copyCurl", label: "复制为 cURL" },
    { key: "replay", icon: <RedoOutlined />, label: "重放请求" },
    { type: "divider" },
    { key: "onlyHost", label: "只看此主机" },
    { key: "hideHost", label: `隐藏此主机（${s.host}）` },
  ];

  const onMenuClick = (s: CaptureSession, key: string): void => {
    switch (key) {
      case "copyUrl":
        void navigator.clipboard.writeText(s.url).then(() => message.success("已复制 URL"));
        break;
      case "copyPath":
        void navigator.clipboard.writeText(`${s.method} ${s.url}`).then(() => message.success("已复制请求行"));
        break;
      case "copyCurl":
        void navigator.clipboard.writeText(buildCurl(s)).then(() => message.success("已复制 cURL"));
        break;
      case "replay":
        void window.ecap.replay(s).then((r) =>
          r.ok ? message.success(r.detail) : message.error(r.detail),
        );
        break;
      case "onlyHost":
        setQuery(`host:${s.host} ` + query.replace(/host:\S+\s*/g, ""));
        break;
      case "hideHost":
        hideHost(s.host);
        message.info(`已隐藏 ${s.host}（设置里可恢复）`);
        break;
    }
  };

  const columns: ColumnsType<CaptureSession> = [
    {
      title: "#",
      key: "seq",
      width: 56,
      render: (_v, r) => <span className="cap-idx">{r.seq}</span>,
    },
    {
      title: "方法",
      dataIndex: "method",
      width: 86,
      render: (m: string) => <span className={`cap-method ${methodClassOf(m)}`}>{m}</span>,
    },
    {
      title: "主机",
      dataIndex: "host",
      width: 200,
      ellipsis: true,
      render: (h: string, r) => (
        <span className="cap-host">
          {h}
          {r.replay && <em className="cap-protocol is-replay">重放</em>}
          {!r.replay && <em className="cap-protocol">{r.protocol}</em>}
        </span>
      ),
    },
    {
      title: "路径",
      dataIndex: "path",
      ellipsis: true,
      render: (p: string) => <span className="cap-path">{p}</span>,
    },
    {
      title: "状态",
      dataIndex: "responseStatus",
      width: 76,
      render: (_v, r) => {
        const cls = statusClassOf(r);
        const label = cls === "error" ? "ERR" : r.responseStatus ?? "…";
        return <span className={`cap-status s-${cls}`}>{STATUS_LABEL[cls] || label}</span>;
      },
    },
    {
      title: "类型",
      key: "mime",
      width: 120,
      ellipsis: true,
      render: (_v, r) => {
        const ct = contentTypeOf(r.responseHeaders);
        return <span className="cap-mime">{ct ? ct.split(";")[0] : "-"}</span>;
      },
    },
    {
      title: "大小",
      key: "size",
      width: 84,
      align: "right",
      render: (_v, r) => <span className="cap-size">{formatBytes(base64ByteSize(r.responseBody))}</span>,
    },
    {
      title: "时间",
      dataIndex: "startedAt",
      width: 118,
      render: (t: number, r) => (
        <span className="cap-time">
          {formatTime(t)}
          <em>{formatDuration(r.durationMs)}</em>
        </span>
      ),
    },
  ];

  return (
    <section className="session-list">
      <div className="session-list__toolbar">
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索或语法过滤：host: path: method: status: body:"
          value={query}
          ref={searchRef}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Popover
          trigger="click"
          placement="bottomRight"
          content={
            <Space direction="vertical" size={8} style={{ width: 240 }}>
              {settings.presets.length > 0 && (
                <>
                  {settings.presets.map((p) => (
                    <Space key={p.name} style={{ width: "100%", justifyContent: "space-between" }}>
                      <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setQuery(p.query)}>
                        {p.name}
                      </Button>
                      <Button type="text" size="small" danger onClick={() => deletePreset(p.name)}>
                        删
                      </Button>
                    </Space>
                  ))}
                  <div style={{ borderTop: "1px solid rgba(128,128,128,.25)", paddingTop: 4 }} />
                </>
              )}
              <Input
                size="small"
                placeholder="预设名称"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
              />
              <Button
                size="small"
                type="primary"
                disabled={!query.trim()}
                onClick={() => {
                  savePreset({ name: presetName.trim() || query.trim().slice(0, 20), query });
                  setPresetName("");
                  message.success("已保存预设");
                }}
              >
                保存当前过滤
              </Button>
            </Space>
          }
        >
          <Button icon={<FilterOutlined />} />
        </Popover>
        <Select
          allowClear
          placeholder="方法"
          style={{ width: 110 }}
          value={filterMethod ?? undefined}
          onChange={(v) => setFilterMethod(v ?? null)}
          options={METHOD_OPTIONS.map((m) => ({ label: m, value: m }))}
        />
        <Select
          style={{ width: 110 }}
          value={filterStatus}
          onChange={(v) => setFilterStatus(v as StatusFilter)}
          options={[
            { label: "全部状态", value: "all" },
            { label: "2xx 成功", value: "success" },
            { label: "3xx 跳转", value: "redirect" },
            { label: "4xx 客户端错", value: "clientError" },
            { label: "5xx 服务端错", value: "serverError" },
            { label: "错误 ERR", value: "error" },
            { label: "未完成", value: "pending" },
          ]}
        />
        <span className="session-list__count">
          {filtered.length}/{stats.total}
        </span>
        <Switch
          size="small"
          checkedChildren="降噪"
          unCheckedChildren="降噪"
          checked={settings.hideStatic}
          onChange={(v) => updateSettings({ hideStatic: v })}
        />
        {settings.hiddenHosts.length > 0 && (
          <Button size="small" onClick={() => updateSettings({ hiddenHosts: [] })}>
            清除隐藏({settings.hiddenHosts.length})
          </Button>
        )}
      </div>

      <div className="session-list__table" ref={scrollRef}>
        {sessions.length === 0 && !paused ? (
          <div className="session-list__empty">
            <Empty description="暂无流量。点击右上角「证书引导」配置代理后即可抓包" />
          </div>
        ) : (
          <>
            <Table<CaptureSession>
              size="small"
              virtual
              rowKey="id"
              columns={columns}
              dataSource={filtered}
              pagination={false}
              rowClassName={(r) => (r.id === selectedId ? "is-selected" : "")}
              onRow={(r) => ({
                onClick: () => select(r.id),
                onContextMenu: (e) => {
                  e.preventDefault();
                  select(r.id);
                  setMenu({ x: e.clientX, y: e.clientY, session: r });
                },
              })}
              scroll={{ y: "calc(100% - 36px)", x: "max-content" }}
            />
            {paused && (
              <div className="session-list__overlay">已暂停采集 — 点击顶部「继续」恢复</div>
            )}
            {!follow && filtered.length > 0 && (
              <Button
                className="session-list__goto-bottom"
                size="small"
                icon={<VerticalAlignBottomOutlined />}
                onClick={scrollToEnd}
              >
                跟随最新
              </Button>
            )}
          </>
        )}
      </div>

      {menu && (
        <Dropdown
          open
          menu={{
            items: contextMenuItems(menu.session),
            onClick: ({ key, domEvent }) => {
              domEvent.stopPropagation();
              onMenuClick(menu.session, key);
              setMenu(null);
            },
          }}
          onOpenChange={(open) => {
            if (!open) setMenu(null);
          }}
        >
          <span style={{ position: "fixed", left: menu.x, top: menu.y, width: 0, height: 0 }} />
        </Dropdown>
      )}
    </section>
  );
};

export default SessionList;
