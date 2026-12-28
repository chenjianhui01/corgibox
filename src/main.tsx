import "./lib/initLanguage";
import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { CaptureEditor } from "./pages/CaptureEditor";
import { CaptureToast } from "./pages/CaptureToast";
import { OcrResult } from "./pages/OcrResult";
import { PinnedCapture } from "./pages/PinnedCapture";
import "./styles.css";
import "./workspace.css";

const GifPreview = lazy(async () => ({
  default: (await import("./pages/GifPreview")).GifPreview,
}));
const windowMode = new URLSearchParams(window.location.search).get("window");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {windowMode === "gif" ? (
      <Suspense fallback={null}>
        <GifPreview />
      </Suspense>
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
