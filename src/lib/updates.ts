import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import { version } from "../../package.json";

type Release = {
  latestVersion: string;
  available: boolean;
  publishedAt: string | null;
  retryAt?: number | null;
  notes: string;
  arch: "arm64" | "x86_64";
  package: { name: string; size: number } | null;
};
type Check = Release & { checkedAt: number };
type State = {
  automatic: boolean;
  checking: boolean;
  result?: Check;
  attemptedAt: number;
  error?: string;
  skipped?: string;
};

const key = "corgibox.updates";
const day = 24 * 60 * 60 * 1000;

function restore(): State {
  const initial = { automatic: false, checking: false, attemptedAt: 0 };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!saved) return initial;
    initial.automatic = saved.automatic === true;
    if (saved.version !== version || saved.source !== "github") return initial;
    const { result, attemptedAt } = saved;
    return {
      ...initial,
      attemptedAt: Number.isSafeInteger(attemptedAt) ? attemptedAt : 0,
      skipped: typeof saved.skipped === "string" ? saved.skipped : undefined,
      result:
        typeof result?.available === "boolean" &&
        typeof result.latestVersion === "string" &&
        typeof result.notes === "string" &&
        ["arm64", "x86_64"].includes(result.arch) &&
        (result.publishedAt === null
          ? Number.isSafeInteger(result.retryAt) && result.retryAt > 0
          : Number.isFinite(Date.parse(result.publishedAt))) &&
        (result.package === null ||
          (typeof result.package?.name === "string" &&
            Number.isSafeInteger(result.package.size))) &&
        Number.isSafeInteger(result.checkedAt)
          ? result
          : undefined,
    };
  } catch {
    return initial;
  }
}

let state = restore();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function update(patch: Partial<State>) {
  state = { ...state, ...patch };
  if (!state.checking || patch.automatic !== undefined) {
    const { automatic, result, attemptedAt, skipped } = state;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          version,
          source: "github",
          automatic,
          result,
          attemptedAt,
          skipped,
        }),
      );
    } catch {
      state = {
        ...state,
        error: t("无法保存更新偏好，当前更改仅本次运行有效。"),
      };
    }
  }
  listeners.forEach((listener) => listener());
}

export function useUpdates() {
  return useSyncExternalStore(subscribe, () => state);
}

export function setAutomatic(automatic: boolean) {
  update({ automatic });
}

export function setSkipped(skip: boolean) {
  update({ skipped: skip ? state.result?.latestVersion : undefined });
}

export async function checkForUpdates(background = false) {
  if (state.checking) return;
  update({ checking: true, error: undefined });
  try {
    const release = await invoke<Release>("check_for_updates");
    const now = Date.now();
    update({
      checking: false,
      result: { ...release, checkedAt: now },
      attemptedAt: now,
    });
  } catch (error) {
    update({
      checking: false,
      attemptedAt: Date.now(),
      error: background ? undefined : String(error),
    });
  }
}

// 仅主窗口负责定时检查。窗口隐藏时保留计时器，唤醒 Mac 后重新核对时间。
export function useAutomaticUpdates() {
  const snapshot = useUpdates();
  useEffect(() => {
    if (!snapshot.automatic || snapshot.checking) return;
    let timer: number;
    const schedule = () => {
      clearTimeout(timer);
      if (!state.automatic || state.checking) return;
      const elapsed = Date.now() - state.attemptedAt;
      if (elapsed >= day || elapsed < 0 || !state.attemptedAt) {
        void checkForUpdates(true);
      } else {
        timer = window.setTimeout(schedule, day - elapsed);
      }
    };
    schedule();
    window.addEventListener("focus", schedule);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", schedule);
    };
  }, [snapshot.automatic, snapshot.checking, snapshot.attemptedAt]);
  return snapshot.result?.available &&
    snapshot.result.latestVersion !== snapshot.skipped
    ? snapshot.result.latestVersion
    : null;
}

export function openAboutLink(
  link:
    | "feedback"
    | "download"
    | "project"
    | "issues"
    | "releases"
    | "licenses",
) {
  if (link === "licenses") return invoke<void>("open_license_notices");
  return invoke<void>(
    "open_about_link",
    link === "download"
      ? { link, version: state.result?.latestVersion }
      : { link },
  );
}
