import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles/index.css";
import { OffscreenApp } from "./OffscreenApp.js";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <OffscreenApp />
    </StrictMode>,
  );
}
