import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import { version } from "../../package.json";

type Release = { latestVersion: string; available: boolean };
type Check = Release & { checkedAt: number };
type State = {
  automatic: boolean;
  checking: boolean;
  result?: Check;
  attemptedAt: number;
  error?: string;
};

const key = "corgibox.updates";
const day = 24 * 60 * 60 * 1000;

function restore(): State {
  const initial = { automatic: false, checking: false, attemptedAt: 0 };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!saved) return initial;
    initial.automatic = saved.automatic === true;
    if (saved.version !== version) return initial;
    const { result, attemptedAt } = saved;
    return {
      ...initial,
      attemptedAt: Number.isSafeInteger(attemptedAt) ? attemptedAt : 0,
      result:
        typeof result?.available === "boolean" &&
        typeof result.latestVersion === "string" &&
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
    const { automatic, result, attemptedAt } = state;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ version, automatic, result, attemptedAt }),
      );
    } catch {
      state = { ...state, error: "无法保存更新偏好，当前更改仅本次运行有效。" };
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

export async function checkForUpdates() {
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
    update({ checking: false, attemptedAt: Date.now(), error: String(error) });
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
        void checkForUpdates();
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
  return snapshot.result?.available ? snapshot.result.latestVersion : null;
}

export function openAboutLink(link: "feedback" | "download" | "website") {
  return invoke<void>("open_about_link", { link });
}
