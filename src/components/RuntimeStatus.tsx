import { errorText, t, locale } from "../lib/i18n";
import { permissions } from "../lib/settingsSearch";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, ShieldCheck, ExternalLink } from "lucide-react";
import type { RuntimeDiagnostics } from "../types";
import { openScreenCaptureSettings, runtimeDiagnostics } from "../lib/tauri";
import { FailureNotice } from "./Controls";

export function useRuntimeStatus(enabled: boolean) {
  const [value, setValue] = useState<RuntimeDiagnostics>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkedAt, setCheckedAt] = useState("");
  const sequence = useRef(0);
  const check = useCallback(
    async (action: "auto" | "manual" | "retry" = "manual") => {
      const seq = ++sequence.current;
      setBusy(true);
      setError("");
      setCheckedAt("");
      try {
        const result = await runtimeDiagnostics(action === "retry");
        if (seq !== sequence.current) return;
        setValue(result);
        if (action !== "auto") {
          setCheckedAt(
            new Date().toLocaleTimeString(locale(), { hour12: false }),
          );
        }
      } catch (e) {
        if (seq === sequence.current) {
          setValue(undefined);
          setError(t("检查失败：") + errorText(e));
        }
      } finally {
        if (seq === sequence.current) setBusy(false);
      }
    },
    [],
  );
  useEffect(() => {
    if (!enabled) {
      setValue(undefined);
      setError("");
      setCheckedAt("");
      setBusy(false);
      return;
    }
    const refresh = () => void check("auto");
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      sequence.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [check, enabled]);
  return { value, error, busy, check, checkedAt };
}

type Diagnostics = ReturnType<typeof useRuntimeStatus>;

export function CheckResult({
  state,
  summary,
}: {
  state: Diagnostics;
  summary: string;
}) {
  return (
    <span aria-live="polite" aria-atomic="true">
      {state.checkedAt && (
        <span className="check-result">
          {state.checkedAt} {t("检查完成 ·")} {summary}
        </span>
      )}
    </span>
  );
}

export function CheckButton({ state }: { state: Diagnostics }) {
  return (
    <button
      type="button"
      className="icon-text-button check-status"
      disabled={state.busy}
      onClick={() => void state.check()}
    >
      <RefreshCw size={14} />
      {state.busy ? t("检查中…") : t("重新检查")}
    </button>
  );
}

export function SystemPermissions({ state: shared }: { state?: Diagnostics }) {
  const own = useRuntimeStatus(!shared);
  const state = shared ?? own;
  const [openError, setOpenError] = useState("");
  const open = async (accessibility: boolean) => {
    setOpenError("");
    try {
      await openScreenCaptureSettings(accessibility);
    } catch (e) {
      setOpenError(t("无法打开系统设置：") + errorText(e));
    }
  };
  return (
    <section
      className="settings-section"
      aria-labelledby="permissions-title"
      data-setting="permissions"
      aria-busy={state.busy}
    >
      <div className="settings-section-heading">
        <span className="settings-section-icon">
          <ShieldCheck size={18} />
        </span>
        <div>
          <div className="setting-name">
            <h2 id="permissions-title">{t("系统权限")}</h2>
            <CheckResult
              state={state}
              summary={t(
                "已授权 {0}/{1} 项",
                permissions.filter(({ id }) => state.value?.[id]).length,
                permissions.length,
              )}
            />
          </div>
          <p>
            {t(
              "从系统设置返回后会自动检查。屏幕录制授权未生效时，请重启柯基盒。",
            )}
          </p>
        </div>
        <CheckButton state={state} />
      </div>
      {state.error && <FailureNotice message={state.error} />}
      {openError && <FailureNotice message={openError} />}
      <div>
        {permissions.map(({ id, title, detail }) => {
          const granted = state.value?.[id];
          return (
            <div className="permission-row" data-setting={id} key={id}>
              <div className="shortcut-copy">
                <div className="setting-name">
                  <strong>{t(title)}</strong>
                  <span
                    className="state-badge"
                    data-state={
                      granted === undefined
                        ? undefined
                        : granted
                          ? "ok"
                          : id === "screenRecording"
                            ? "issue"
                            : undefined
                    }
                  >
                    {granted === undefined
                      ? state.error
                        ? t("未知")
                        : t("检查中…")
                      : granted
                        ? t("已授权")
                        : t("未授权")}
                  </span>
                </div>
                <small>{t(detail)}</small>
              </div>
              {granted === false && (
                <button
                  className="icon-text-button"
                  type="button"
                  aria-label={t("打开") + title + t("系统设置")}
                  onClick={() => void open(id === "accessibility")}
                >
                  {t("打开系统设置")}
                  <ExternalLink size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function ShortcutStatus({
  state,
  value,
  saved,
}: {
  state: Diagnostics;
  value: string;
  saved: string;
}) {
  if (value !== saved)
    return (
      <span className="state-badge" data-state="draft">
        {t("待保存")}
      </span>
    );
  if (!value) return null;
  const item = state.value?.shortcuts.find(
    (item) => item.accelerator === saved,
  );
  if (!item)
    return (
      <span className="state-badge">
        {state.busy ? t("检查中…") : t("状态未知")}
      </span>
    );
  return (
    <span className="state-badge" data-state={item.registered ? "ok" : "issue"}>
      {item.registered ? t("已注册") : t("未注册")}
    </span>
  );
}
