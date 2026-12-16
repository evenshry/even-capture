import { useMemo } from "react";
import { App as AntApp, Empty, Input, Select, Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import { SearchOutlined } from "@ant-design/icons";
import type { CaptureSession } from "@shared/capture";
import { useCaptureStore, type StatusFilter } from "@/store/useCaptureStore";
import { filterSessions, statusClassOf } from "@/utils/filters";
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

// 会话列表面板
const SessionList: React.FC = () => {
  const { message } = AntApp.useApp();
  const sessions = useCaptureStore((s) => s.sessions);
  const selectedId = useCaptureStore((s) => s.selectedId);
  const select = useCaptureStore((s) => s.select);
  const filterText = useCaptureStore((s) => s.filterText);
  const setFilterText = useCaptureStore((s) => s.setFilterText);
  const filterMethod = useCaptureStore((s) => s.filterMethod);
  const setFilterMethod = useCaptureStore((s) => s.setFilterMethod);
  const filterStatus = useCaptureStore((s) => s.filterStatus);
  const setFilterStatus = useCaptureStore((s) => s.setFilterStatus);
  const paused = useCaptureStore((s) => s.paused);

  const filtered = useMemo(
    () => filterSessions(sessions, { text: filterText, method: filterMethod, status: filterStatus }),
    [sessions, filterText, filterMethod, filterStatus],
  );
  const stats = useCaptureStore((s) => s.stats);

  const methods = useMemo(() => [...new Set(sessions.map((s) => s.method))], [sessions]);

  const columns: ColumnsType<CaptureSession> = [
    {
      title: "#",
      key: "idx",
      width: 56,
      render: (_v, _r, i) => <span className="cap-idx">{i + 1}</span>,
    },
    {
      title: "方法",
      dataIndex: "method",
      width: 76,
      render: (m: string) => (
        <span className={`cap-method ${methodClassOf(m)}`}>{m}</span>
      ),
    },
    {
      title: "主机",
      dataIndex: "host",
      width: 200,
      ellipsis: true,
      render: (h: string, r) => (
        <span className="cap-host">
          {h}
          <em className="cap-protocol">{r.protocol}</em>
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
          placeholder="搜索 URL / 主机 / 路径"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
        />
        <Select
          allowClear
          placeholder="方法"
          style={{ width: 110 }}
          value={filterMethod ?? undefined}
          onChange={(v) => setFilterMethod(v ?? null)}
          options={methods.map((m) => ({ label: m, value: m }))}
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
      </div>

      <div className="session-list__table">
        {sessions.length === 0 && !paused ? (
          <div className="session-list__empty">
            <Empty description="暂无流量。点击右上角「证书引导」配置代理后即可抓包" />
          </div>
        ) : (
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
              onDoubleClick: () => {
                void navigator.clipboard
                  .writeText(r.url)
                  .then(() => message.success("已复制 URL"));
              },
            })}
            scroll={{ y: "calc(100% - 36px)", x: "max-content" }}
          />
        )}
      </div>
    </section>
  );
};

export default SessionList;
