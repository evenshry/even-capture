import type { CaptureSession, ProxyStatus } from "@shared/capture";

declare global {
  interface Window {
    ecap: EcapBridge;
  }
}

// 让类型检查确认 preload 桥与 shared 类型一致（运行时由 preload.ts 保证）
export type { CaptureSession, ProxyStatus };
