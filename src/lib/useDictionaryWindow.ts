import { useEffect } from "react";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { OcrResultPayload } from "../types";

export function useDictionaryWindow(
  documentId: string | undefined,
  layout: OcrResultPayload["lookupLayout"],
  detailed: boolean,
) {
  useEffect(() => {
    if (!layout) return;
    const key = "dictionary-window-" + (detailed ? "full" : layout);
    const [w, h] = detailed
      ? [1040, 700]
      : layout === "word"
        ? [560, 520]
        : [620, 580];
    const saved = localStorage.getItem(key)?.split(",").map(Number);
    const width = Math.min(
      Math.max(detailed ? 720 : 510, saved?.[0] || w),
      window.screen.availWidth || w,
    );
    const height = Math.min(
      Math.max(detailed ? 480 : 420, saved?.[1] || h),
      window.screen.availHeight || h,
    );
    void getCurrentWindow()
      .setSize(new LogicalSize(width, height))
      .catch(() => {});
    let timer: number | undefined;
    const remember = () => {
      clearTimeout(timer);
      timer = window.setTimeout(
        () => localStorage.setItem(key, [innerWidth, innerHeight].join(",")),
        300,
      );
    };
    const ready = window.setTimeout(
      () => window.addEventListener("resize", remember),
      350,
    );
    return () => {
      clearTimeout(timer);
      clearTimeout(ready);
      window.removeEventListener("resize", remember);
    };
  }, [documentId, layout, detailed]);
}
