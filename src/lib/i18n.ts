import { useSyncExternalStore } from "react";
import english from "./en.json";

export type InterfaceLanguage = "zh-CN" | "en";
const cacheKey = "corgibox.uiLanguage";
const listeners = new Set<() => void>();
let current: InterfaceLanguage = "zh-CN";
try {
  if (localStorage.getItem(cacheKey) === "en") current = "en";
} catch {
  // Webviews may have no persistent storage.
}

export const locale = () => current;

export function setInterfaceLanguage(language?: InterfaceLanguage) {
  const next = language === "en" ? "en" : "zh-CN";
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (current === next) return;
  current = next;
  try {
    localStorage.setItem(cacheKey, next);
  } catch {
    // The native settings store is authoritative.
  }
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useInterfaceLanguage() {
  return useSyncExternalStore(subscribe, locale, locale);
}

// Only pass application copy as the key. User content is interpolated once.
export function t(source: string, ...args: unknown[]): string {
  const template =
    current === "en" && Object.hasOwn(english, source)
      ? english[source as keyof typeof english]
      : source;
  return args.length
    ? template.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)]))
    : template;
}

// Native service errors can include an HTTP status. Keep unknown details intact.
export function errorText(error: unknown) {
  const raw = String(error);
  if (current !== "en") return raw;
  const match = /^(.+)（HTTP (\d{3})）$/.exec(raw);
  if (match && Object.hasOwn(english, match[1])) {
    return t(match[1]) + " (HTTP " + match[2] + ")";
  }
  const battery = /^电量不高于 (\d+)%\uFF0C低电量保护已生效$/.exec(raw);
  if (battery) return t("电量不高于 {0}%，低电量保护已生效", battery[1]);
  const detail = raw.indexOf("：");
  if (detail > 0) {
    const key = raw.slice(0, detail + 1) + "{0}";
    if (Object.hasOwn(english, key)) return t(key, raw.slice(detail + 1));
  }
  return t(raw);
}
