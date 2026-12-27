import "./appearance";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { locale, setInterfaceLanguage, type InterfaceLanguage } from "./i18n";

// Start with the cached language so a warm overlay can paint immediately.
setInterfaceLanguage(locale());
if ("__TAURI_INTERNALS__" in window) {
  let changed = false;
  const sync = async () => {
    const value = await invoke<InterfaceLanguage>("ui_language");
    if (!changed) setInterfaceLanguage(value);
  };
  void listen<InterfaceLanguage>("ui-language-changed", ({ payload }) => {
    changed = true;
    setInterfaceLanguage(payload);
  })
    .then(sync, sync)
    .catch(console.error);
}
