import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { t, locale } from "./i18n";
import { useAppEvent } from "./useAppEvent";

interface Status {
  health: string;
  recovered: boolean;
  until?: number;
}

export function useMonitor(paused?: boolean | null) {
  const [value, set] = useState<Status>();
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const reload = () => refresh((v) => v + 1);
  useAppEvent("monitor-health", reload);
  useAppEvent("clipboard-paused", reload);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let active = true;
    void invoke<Status>("monitor_status").then(
      (v) => {
        if (active) {
          set(v);
          setFailed(false);
        }
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [revision, paused]);
  const health = failed ? "failed" : value?.health;
  const message = paused
    ? value?.until
      ? t(
          "暂停至 {0}",
          new Date(value.until * 1000).toLocaleTimeString(locale(), {
            hour: "2-digit",
            minute: "2-digit",
          }),
        )
      : t("监听已暂停")
    : health === "failed"
      ? t("监听异常")
      : health === "recovering"
        ? t("正在恢复监听")
        : health === "disabled"
          ? t("未启用监听")
          : health === "starting"
            ? t("正在启动监听")
            : t("正在监听剪贴板");
  return { message, health, recovered: value?.recovered, reload };
}
