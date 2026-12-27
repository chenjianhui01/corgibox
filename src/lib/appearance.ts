import { setTheme } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
let nativeTheme: "dark" | "light" | null | undefined;

export function applyAppearance() {
  const mode = localStorage.getItem("theme");
  const theme = mode === "dark" || mode === "light" ? mode : null;
  document.documentElement.dataset.theme =
    theme ?? (scheme?.matches ? "dark" : "light");

  // macOS 原生标题栏由应用统一管理。跟随系统时解除覆盖，不能锁定为当前颜色。
  if (
    isTauri() &&
    nativeTheme !== theme &&
    getCurrentWindow().label === "main"
  ) {
    nativeTheme = theme;
    void setTheme(theme).catch((error) => {
      if (nativeTheme === theme) nativeTheme = undefined;
      console.error("Failed to sync native appearance", error);
    });
  }
}

scheme?.addEventListener?.("change", applyAppearance);
window.addEventListener("storage", (e) => {
  if (!e.key || e.key === "theme") applyAppearance();
});
applyAppearance();
