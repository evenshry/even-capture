import type { EcapBridge } from "@shared/capture";

declare global {
  interface Window {
    ecap: EcapBridge;
  }
}

export {};
