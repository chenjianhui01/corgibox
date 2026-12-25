import "./lib/initLanguage";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QuickPanel } from "./pages/QuickPanel";
import "./styles.css";
import "./workspace.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QuickPanel />
  </StrictMode>,
);
