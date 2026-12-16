import { App as AntApp, ConfigProvider, theme as antdTheme } from "antd";
import zhCN from "antd/locale/zh_CN";
import CaptureApp from "./CaptureApp";
import { useThemeStore } from "@/store/useThemeStore";

// 应用主组件 - AntD 主题与业务根（与 etools 同一主题体系）
function App() {
  const mode = useThemeStore((s) => s.mode);

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: mode === "dark" ? "#f25962" : "#e0484f",
          borderRadius: 8,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "PingFang SC", "Inter", "Segoe UI", Roboto, "Noto Sans", sans-serif',
          fontSize: 14,
        },
        algorithm:
          mode === "dark" ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
      }}
    >
      <AntApp>
        <CaptureApp />
      </AntApp>
    </ConfigProvider>
  );
}

export default App;
