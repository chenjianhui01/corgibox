import { useCallback, useEffect, useRef, useState } from "react";
import { Activity } from "lucide-react";
import type { RuntimeDiagnostics } from "../types";
import { openScreenCaptureSettings, runtimeDiagnostics } from "../lib/tauri";
import { FailureNotice } from "./Controls";

export function RuntimeStatus() {
  const [value, setValue] = useState<RuntimeDiagnostics>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const check = useCallback(async (retry = false) => {
    const seq = ++sequence.current;
    setBusy(true);
    setError("");
    try {
      const result = await runtimeDiagnostics(retry);
      if (seq === sequence.current) setValue(result);
    } catch (e) {
      if (seq === sequence.current) setError("读取诊断信息失败：" + String(e));
    } finally {
      if (seq === sequence.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    const refresh = () => void check();
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      sequence.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [check]);
  const failed = value?.shortcuts.filter((s) => !s.registered) ?? [];
  return (
    <div className="runtime-status" aria-busy={busy}>
      <details>
        <summary>
          <Activity size={16} />
          快捷键与权限
          {value && (
            <>
              <span className={value.screenRecording ? "ok" : "issue"}>
                录屏{value.screenRecording ? "已授权" : "未授权"}
              </span>
              <span>辅助功能{value.accessibility ? "已授权" : "未授权"}</span>
              <span className={failed.length ? "issue" : "ok"}>
                {failed.length
                  ? failed.length + " 个快捷键未注册"
                  : value.shortcuts.length + " 个快捷键已注册"}
              </span>
            </>
          )}
          <span>{busy ? "检查中…" : "详情"}</span>
        </summary>
        {value && (
          <>
            {(
              [
                ["屏幕录制", value.screenRecording],
                ["辅助功能（可选）", value.accessibility],
              ] as const
            ).map(([label, granted], i) => (
              <div className="diagnostic-row" key={label}>
                <strong>{label}</strong>
                <span>{granted ? "已授权" : "未授权"}</span>
                {!granted && (
                  <button
                    className="icon-text-button"
                    onClick={() =>
                      void openScreenCaptureSettings(i === 1).catch((e) =>
                        setError(String(e)),
                      )
                    }
                  >
                    打开系统设置
                  </button>
                )}
              </div>
            ))}
            {value.shortcuts.map((s) => (
              <div key={s.accelerator} className="diagnostic-row">
                <strong>{s.label}</strong>
                <kbd>{s.accelerator}</kbd>
                <span className={s.registered ? "ok" : "issue"}>
                  {s.registered
                    ? "已注册"
                    : s.error || "未注册，请检查是否被占用"}
                </span>
              </div>
            ))}
          </>
        )}
        <div className="diagnostic-row">
          <span>仅检查已保存的快捷键。录屏授权后如未生效，请重启柯基盒。</span>
          {failed.length > 0 && (
            <button
              disabled={busy}
              className="icon-text-button"
              onClick={() => void check(true)}
            >
              重试未注册项
            </button>
          )}
          <button
            disabled={busy}
            className="icon-text-button"
            onClick={() => void check()}
          >
            重新检查
          </button>
        </div>
      </details>
      {error && <FailureNotice message={error} retry={() => void check()} />}
    </div>
  );
}
