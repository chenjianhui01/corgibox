import { getCurrentWindow } from "@tauri-apps/api/window";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { getCaptureImage } from "../lib/tauri";
import type { CaptureImage } from "../types";

export function PinnedCapture() {
  const id = new URLSearchParams(window.location.search).get("id") ?? "";
  const [image, setImage] = useState<CaptureImage | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!id) {
      setError("缺少截图 ID");
      return;
    }
    void getCaptureImage(id)
      .then(setImage)
      .catch((reason) => setError(String(reason)));
  }, [id]);

  return (
    <main className="pin-window" data-tauri-drag-region>
      <button
        className="pin-close"
        aria-label="关闭贴图"
        onClick={() => void getCurrentWindow().close()}
      >
        <X size={16} />
      </button>
      {image ? (
        <img src={image.dataUrl} alt="桌面贴图" draggable={false} />
      ) : (
        <span className="pin-status">{error || "正在加载贴图…"}</span>
      )}
    </main>
  );
}
