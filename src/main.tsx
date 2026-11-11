import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { CaptureEditor } from "./pages/CaptureEditor";
import { PinnedCapture } from "./pages/PinnedCapture";
import { QuickPanel } from "./pages/QuickPanel";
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

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {windowMode === "quick" ? (
      <QuickPanel />
    ) : windowMode === "editor" ? (
      <CaptureEditor />
    ) : windowMode === "pin" ? (
      <PinnedCapture />
    ) : (
      <App />
    )}
  </StrictMode>,
);
