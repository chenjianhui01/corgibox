import "./lib/initLanguage";
import { createRoot } from "react-dom/client";
import { CaptureOverlayV2 } from "./pages/CaptureOverlayV2";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<CaptureOverlayV2 />);
