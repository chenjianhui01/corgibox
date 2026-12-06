import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { CaptureEditor } from "./pages/CaptureEditor";
import { CaptureOverlayV2 } from "./pages/CaptureOverlayV2";
import { CaptureToast } from "./pages/CaptureToast";
import { OcrResult } from "./pages/OcrResult";
import { PinnedCapture } from "./pages/PinnedCapture";
import "./styles.css";

const windowMode = new URLSearchParams(window.location.search).get("window");

if (windowMode === "editor") {
  document.documentElement.classList.add("editor-window");
}
if (windowMode === "capture-overlay-v2") {
  document.documentElement.classList.add("capture-overlay-v2-root");
}
if (windowMode === "pin") {
  document.documentElement.classList.add("pin-window-root");
}
if (windowMode === "ocr-result") {
  document.documentElement.classList.add("ocr-window-root");
}
if (windowMode === "capture-toast") {
  document.documentElement.classList.add("capture-toast-root");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {windowMode === "capture-overlay-v2" ? (
      <CaptureOverlayV2 />
    ) : windowMode === "editor" ? (
      <CaptureEditor />
    ) : windowMode === "pin" ? (
      <PinnedCapture />
    ) : windowMode === "ocr-result" ? (
      <OcrResult />
    ) : windowMode === "capture-toast" ? (
      <CaptureToast />
    ) : (
      <App />
    )}
  </StrictMode>,
);
