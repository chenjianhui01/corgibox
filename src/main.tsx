import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { CaptureEditor } from "./pages/CaptureEditor";
import { CaptureToast } from "./pages/CaptureToast";
import { OcrResult } from "./pages/OcrResult";
import { PinnedCapture } from "./pages/PinnedCapture";
import { QuickPanel } from "./pages/QuickPanel";
import { WindowPicker } from "./pages/WindowPicker";
import "./styles.css";

const windowMode = new URLSearchParams(window.location.search).get("window");

if (windowMode === "quick") {
  document.documentElement.classList.add("quick-window");
}
if (windowMode === "editor") {
  document.documentElement.classList.add("editor-window");
}
if (windowMode === "pin") {
  document.documentElement.classList.add("pin-window-root");
}
if (windowMode === "window-picker") {
  document.documentElement.classList.add("window-picker-root");
}
if (windowMode === "ocr-result") {
  document.documentElement.classList.add("ocr-window-root");
}
if (windowMode === "capture-toast") {
  document.documentElement.classList.add("capture-toast-root");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {windowMode === "quick" ? (
      <QuickPanel />
    ) : windowMode === "editor" ? (
      <CaptureEditor />
    ) : windowMode === "pin" ? (
      <PinnedCapture />
    ) : windowMode === "window-picker" ? (
      <WindowPicker />
    ) : windowMode === "ocr-result" ? (
      <OcrResult />
    ) : windowMode === "capture-toast" ? (
      <CaptureToast />
    ) : (
      <App />
    )}
  </StrictMode>,
);
