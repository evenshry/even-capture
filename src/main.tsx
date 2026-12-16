import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/styles/tokens.scss";
import "@/styles/antd-dark.scss";
import "./index.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
