import { useEffect, useState } from "react";
import { App as AntApp, Button, Popconfirm, Switch, Tooltip } from "antd";
import {
  ApiOutlined,
  BookOutlined,
  ClearOutlined,
  DownloadOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
} from "@ant-design/icons";
import ThemeToggle from "@/components/ThemeToggle";
import { useCaptureStore } from "@/store/useCaptureStore";
import { buildHar } from "@/utils/har";
import { formatBytes } from "@/utils/format";
import "./AppHeader.scss";

// 头部：品牌 + 代理状态 + 系统代理开关 + 引导/导出/清空 + 主题
interface AppHeaderProps {
  onOpenOnboarding: () => void;
}

/** body 总量超过该值时，导出 HAR 前询问是否不含 body（防止渲染端一次性 stringify 数十 MB） */
const HAR_BODY_LIMIT = 32 * 1024 * 1024;

const AppHeader: React.FC<AppHeaderProps> = ({ onOpenOnboarding }) => {
  const { message, modal } = AntApp.useApp();
  const status = useCaptureStore((s) => s.status);
  const sessions = useCaptureStore((s) => s.sessions);
  const stats = useCaptureStore((s) => s.stats);
  const paused = useCaptureStore((s) => s.paused);
  const setPaused = useCaptureStore((s) => s.setPaused);
  const clearSessions = useCaptureStore((s) => s.clearSessions);
  const [sysProxy, setSysProxy] = useState(false);
  const [sysProxyLoading, setSysProxyLoading] = useState(false);

  // 开关状态以主进程的接管态为准（窗口重建/刷新后不会错位）
  useEffect(() => {
    void window.ecap.getSystemProxy().then(setSysProxy);
  }, []);

  const handlePause = async (next: boolean): Promise<void> => {
    setPaused(next);
    await window.ecap.setPaused(next);
  };

  const handleSystemProxy = async (enable: boolean): Promise<void> => {
    setSysProxyLoading(true);
    try {
      const result = await window.ecap.toggleSystemProxy(enable);
      // 以主进程返回的实际接管态为准，避免失败时开关错位
      setSysProxy(result.enabled);
      if (result.ok) {
        message.success(result.detail);
      } else {
        message.error(result.detail);
      }
    } finally {
      setSysProxyLoading(false);
    }
  };

  const doExportHar = async (includeBodies: boolean): Promise<void> => {
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const saved = await window.ecap.saveFile(`even-capture-${ts}.har`, buildHar(sessions, includeBodies));
    if (saved) message.success(`已导出：${saved}`);
  };

  const handleExportHar = async (): Promise<void> => {
    if (sessions.length === 0) {
      message.warning("当前没有可导出的会话");
      return;
    }
    if (stats.bytes > HAR_BODY_LIMIT) {
      modal.confirm({
        title: "会话 body 总量较大，如何导出？",
        content: `当前会话 body 约 ${formatBytes(stats.bytes)}，含 body 的 HAR 文件可能很大且导出耗时。`,
        okText: "导出（不含 body）",
        cancelText: "导出（含 body）",
        onOk: () => void doExportHar(false),
        onCancel: () => void doExportHar(true),
      });
      return;
    }
    await doExportHar(true);
  };

  const handleClear = async (): Promise<void> => {
    clearSessions();
    await window.ecap.clearSessions();
  };

  return (
    <header className="app-header">
      <div className="app-header__brand">
        <span className="app-header__logo">ec</span>
        <span className="app-header__name">Even Capture</span>
        <Tooltip
          title={
            status?.running
              ? `代理已启动，监听 ${status.port} 端口`
              : status?.error ?? "代理未启动"
          }
        >
          <span className={`app-header__status ${status?.running ? "is-ok" : "is-bad"}`}>
            <span className="app-header__status-dot" />
            {status?.running ? `:${status.port}` : "离线"}
          </span>
        </Tooltip>
      </div>

      <div className="app-header__actions">
        <div className="app-header__sysproxy">
          <ApiOutlined />
          <span>系统代理</span>
          <Switch size="small" checked={sysProxy} loading={sysProxyLoading} onChange={handleSystemProxy} />
        </div>
        <Button
          type="text"
          icon={paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
          onClick={() => void handlePause(!paused)}
        >
          {paused ? "继续" : "暂停"}
        </Button>
        <Button type="primary" icon={<BookOutlined />} onClick={onOpenOnboarding}>
          证书引导
        </Button>
        <Button type="text" icon={<DownloadOutlined />} onClick={handleExportHar}>
          导出 HAR
        </Button>
        <Popconfirm
          title="清空全部会话？"
          okText="清空"
          cancelText="取消"
          onConfirm={handleClear}
        >
          <Button type="text" icon={<ClearOutlined />} />
        </Popconfirm>
        <span className="app-header__stat" title={`响应总字节 ${stats.bytes}`}>
          {stats.total} 会话
          {stats.errors > 0 && <em className="app-header__stat-err">{stats.errors} 错误</em>}
        </span>
        <ThemeToggle />
      </div>
    </header>
  );
};

export default AppHeader;
