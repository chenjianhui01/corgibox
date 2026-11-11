import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { QuickPanel } from "./pages/QuickPanel";
import "./styles.css";

const isQuickWindow =
  new URLSearchParams(window.location.search).get("window") === "quick";

if (isQuickWindow) {
  document.documentElement.classList.add("quick-window");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isQuickWindow ? <QuickPanel /> : <App />}</StrictMode>,
);
