import { errorText, t } from "../lib/i18n";
import { invoke } from "@tauri-apps/api/core";
import { Sun, Clock3, Square, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Select, FailureNotice } from "../components/Controls";
import { useAppEvent } from "../lib/useAppEvent";
import type { AwakeMode, AwakePreferences, AwakeStatus } from "../types";

const labels = { display: "屏幕常亮", system: "仅保持 Mac 运行" };
const durations = [15, 30, 60, 120, 0];
function duration(minutes: number) {
  if (!minutes) return t("直到手动结束");
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && hours + t(" 小时"), rest && rest + t(" 分钟")]
    .filter(Boolean)
    .join(" ");
}
type Editor = { kind: "custom" | "until" };
type Action =
  | { type: "stop" | "switch" | "forever" }
  | { type: "extend"; minutes: number }
  | { type: "start"; minutes: number; mode: AwakeMode }
  | {
      type: "until";
      date: string;
      deadline: number;
      time: string;
      mode: AwakeMode;
    };
function clock(date: Date) {
  return {
    hours: String(date.getHours()).padStart(2, "0"),
    minutes: String(date.getMinutes()).padStart(2, "0"),
  };
}
function localDay(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

const customDurationKey = "corgibox.awake.customMinutes";
function lastDuration() {
  try {
    const total = Number(localStorage.getItem(customDurationKey));
    if (Number.isInteger(total) && total >= 1 && total <= 1440)
      return {
        hours: String(Math.floor(total / 60)),
        minutes: String(total % 60),
      };
  } catch {
    /* 禁用本地存储时仍能正常计时。 */
  }
  return { hours: "", minutes: "" };
}

function dayPair(now: number) {
  const day = new Date(now);
  const today = localDay(day);
  day.setDate(day.getDate() + 1);
  return [today, localDay(day)];
}

// 日期只随用户输入确定，状态更新或跨分钟时保留原先的选择。
function clockChoice(
  time: ReturnType<typeof clock>,
  fixedDate = "",
  now = new Date(),
) {
  const endTime =
    time.hours.padStart(2, "0") + ":" + time.minutes.padStart(2, "0");
  const day = new Date(now);
  const current = clock(now);
  if (endTime <= current.hours + ":" + current.minutes)
    day.setDate(day.getDate() + 1);
  const date = fixedDate || localDay(day);
  const deadline = Date.parse(date + "T" + endTime + ":00");
  return { time, date, deadline, endTime, fixedDate };
}

function ModeSelect({
  mode,
  change,
  label,
}: {
  mode: AwakeMode;
  change: (mode: AwakeMode) => void;
  label: string;
}) {
  return (
    <Select
      aria-label={label}
      value={mode}
      onChange={(e) => change(e.target.value as AwakeMode)}
    >
      <option value="display">{t("屏幕常亮")}</option>
      <option value="system">{t("仅保持 Mac 运行")}</option>
    </Select>
  );
}

export function AwakeSettings({
  prefs,
  saved,
  change,
  editor,
  closeEditor,
}: {
  prefs: AwakePreferences;
  saved: AwakePreferences;
  change: (prefs: AwakePreferences) => void;
  editor?: Editor;
  closeEditor: () => void;
}) {
  const [status, setStatus] = useState<AwakeStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<Editor["kind"] | null>(null);
  const [mode, setMode] = useState<AwakeMode | null>(null);
  const [custom, setCustom] = useState(lastDuration);
  const [choice, setChoice] = useState(() =>
    clockChoice(clock(new Date(Date.now() + 3600000))),
  );
  const [now, setNow] = useState(Date.now);
  const { time, date, deadline, endTime, fixedDate } = choice;
  const [today, tomorrow] = dayPair(now);
  const input = useRef<HTMLInputElement>(null);
  const isClock = kind === "until";
  const fields = isClock ? time : custom;
  const validClock =
    /^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) &&
    time.hours !== "" &&
    time.minutes !== "";
  const target = new Date(deadline);
  const validTarget =
    validClock &&
    (date === today || date === tomorrow) &&
    Number.isFinite(deadline) &&
    localDay(target) === date &&
    Number(time.hours) === target.getHours() &&
    Number(time.minutes) === target.getMinutes();
  const expired = deadline <= now;
  useEffect(() => {
    if (!isClock) return;
    const refresh = () => setNow(Date.now());
    const timer = window.setTimeout(refresh, 60000 - (Date.now() % 60000));
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [isClock, now]);
  function resetClock() {
    setNow(Date.now());
    setChoice(clockChoice(clock(new Date(Date.now() + 3600000))));
  }
  const active = status?.mode;
  const current = mode ?? active ?? status?.choice ?? saved.mode;
  const patch = (settings: Partial<AwakePreferences>) =>
    change({ ...prefs, ...settings });
  const revision = useRef(0);
  useAppEvent<AwakeStatus>("awake-changed", (next) => {
    revision.current++;
    setStatus(next);
    setError("");
  });
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const id = ++revision.current;
    void invoke<AwakeStatus>("awake_status")
      .then((next) => {
        if (id === revision.current) setStatus(next);
      })
      .catch((e) => setError(t("无法读取保持唤醒状态 · ") + errorText(e)));
    return () => {
      revision.current++;
    };
  }, []);
  useEffect(() => {
    if (editor) {
      if (editor.kind === "until") resetClock();
      else setCustom(lastDuration());
      setKind(editor.kind);
      setMode(null);
      setError("");
    }
  }, [editor]);
  useEffect(() => {
    if (!kind) return;
    const frame = requestAnimationFrame(() => {
      input.current?.scrollIntoView?.({ block: "center" });
      input.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [kind, editor]);
  const close = () => {
    setKind(null);
    setMode(null);
    closeEditor();
  };
  async function run(action: Action, remember = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const id = ++revision.current;
      const next = await invoke<AwakeStatus>("awake_action", { action });
      if (id === revision.current) setStatus(next);
      if (remember && action.type === "start" && next.mode) {
        try {
          localStorage.setItem(customDurationKey, String(action.minutes));
        } catch {
          /* 记忆时长失败不会改变已经启动的会话。 */
        }
      }
      close();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function submit() {
    if (isClock) {
      if (!validClock) {
        setError(t("请输入有效的结束时间，小时为 0–23，分钟为 0–59"));
        return;
      }
      if (!validTarget || deadline <= Date.now()) {
        setNow(Date.now());
        setError(t("结束时间已过或无效，请重新选择"));
        return;
      }
      void run({
        type: "until",
        date,
        time: endTime,
        deadline: deadline / 1000,
        mode: current,
      });
      return;
    }
    const total = Number(custom.hours) * 60 + Number(custom.minutes);
    if (
      !/^\d*$/.test(custom.hours) ||
      !/^\d*$/.test(custom.minutes) ||
      total < 1 ||
      total > 1440
    ) {
      setError(t("请填写整数小时或分钟，总时长为 1 分钟至 24 小时"));
      return;
    }
    void run({ type: "start", minutes: total, mode: current }, true);
  }
  const unsupported = !("__TAURI_INTERNALS__" in window);
  return (
    <section
      className="settings-section awake"
      data-setting="awake"
      aria-labelledby="awake-heading"
    >
      <div className="settings-section-heading">
        <span className="settings-section-icon">
          <Sun size={18} />
        </span>
        <div>
          <h2 id="awake-heading">{t("保持唤醒")}</h2>
          <p>
            {t(
              "让屏幕保持常亮，或允许熄屏并保持 Mac 运行。锁屏与合盖休眠由系统管理。",
            )}
          </p>
        </div>
      </div>
      <div className="awake-session">
        <div className="awake-row">
          <div className="awake-state" role="status">
            <strong>
              <i className={active ? "on" : ""} />
              {active
                ? t(labels[active])
                : !status && !unsupported
                  ? t("正在读取状态…")
                  : t("未开启")}
            </strong>
            <small>
              {active
                ? status?.secondsLeft == null
                  ? t("直到手动结束")
                  : t(
                      "剩余 {0} · {1} 结束",
                      duration(Math.max(1, Math.ceil(status.secondsLeft / 60))),
                      status.until,
                    )
                : t(labels[saved.mode]) + " · " + duration(saved.minutes)}
            </small>
          </div>
          {active ? (
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => void run({ type: "stop" })}
            >
              <Square size={12} />
              {t("结束保持唤醒")}
            </button>
          ) : (
            <button
              type="button"
              className="primary-button"
              disabled={busy || !status}
              onClick={() =>
                void run({
                  type: "start",
                  mode: saved.mode,
                  minutes: saved.minutes,
                })
              }
            >
              <Play size={13} />
              {t("开启保持唤醒")}
            </button>
          )}
        </div>
        <div className="awake-actions">
          {active && (
            <>
              {status?.secondsLeft != null && (
                <>
                  {[30, 60].map((n) => (
                    <button
                      key={n}
                      disabled={busy}
                      onClick={() => void run({ type: "extend", minutes: n })}
                    >
                      {t("延长")} {duration(n)}
                    </button>
                  ))}
                  <button
                    disabled={busy}
                    onClick={() => void run({ type: "forever" })}
                  >
                    {t("直到手动结束")}
                  </button>
                </>
              )}
              <button
                disabled={busy}
                onClick={() => void run({ type: "switch" })}
              >
                {t("切换为")}
                {t(labels[active === "display" ? "system" : "display"])}
              </button>
            </>
          )}
          <button
            aria-pressed={kind === "custom"}
            onClick={() => {
              if (kind !== "custom") setCustom(lastDuration());
              setKind("custom");
              setError("");
            }}
          >
            {t("自定义时长")}
          </button>
          <button
            aria-pressed={kind === "until"}
            onClick={() => {
              resetClock();
              setKind("until");
              setError("");
            }}
          >
            {t("指定结束时间")}
          </button>
        </div>
        {kind && (
          <div
            className="awake-editor"
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                e.target instanceof HTMLInputElement &&
                !e.nativeEvent.isComposing
              )
                submit();
              if (e.key === "Escape") close();
            }}
          >
            <ModeSelect
              label={t("本次唤醒模式")}
              mode={current}
              change={setMode}
            />
            <div
              className="awake-time"
              key={kind}
              role="group"
              aria-label={isClock ? t("结束时间") : t("自定义时长")}
            >
              {isClock && (
                <Select
                  aria-label={t("结束日期")}
                  value={fixedDate}
                  onChange={(e) => {
                    setNow(Date.now());
                    setError("");
                    setChoice(clockChoice(time, e.target.value));
                  }}
                >
                  <option value="">{t("自动")}</option>
                  <option value={today}>{t("今天")}</option>
                  <option value={tomorrow}>{t("明天")}</option>
                  {fixedDate &&
                    fixedDate !== today &&
                    fixedDate !== tomorrow && (
                      <option disabled value={fixedDate}>
                        {t("已过期")}
                      </option>
                    )}
                </Select>
              )}
              {(["hours", "minutes"] as const).map((key) => {
                const hours = key === "hours";
                return (
                  <label key={key}>
                    <input
                      ref={hours ? input : undefined}
                      aria-label={
                        isClock
                          ? hours
                            ? t("结束小时")
                            : t("结束分钟")
                          : hours
                            ? t("自定义小时数")
                            : t("自定义分钟数")
                      }
                      inputMode="numeric"
                      placeholder={isClock ? "00" : "0"}
                      value={fields[key]}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        setError("");
                        const next = { ...fields, [key]: e.target.value };
                        if (isClock) {
                          setNow(Date.now());
                          setChoice(clockChoice(next, fixedDate));
                        } else setCustom(next);
                      }}
                    />
                    {isClock
                      ? hours
                        ? t("时")
                        : t("分")
                      : hours
                        ? t("小时")
                        : t("分钟")}
                  </label>
                );
              })}
            </div>
            <button
              className="primary-button"
              disabled={busy || !status}
              onClick={submit}
            >
              <Clock3 size={14} />
              {active ? t("重新计时") : t("立即开启")}
            </button>
            <button
              className="text-button"
              onClick={() => {
                close();
                setError("");
              }}
            >
              {t("取消")}
            </button>
            {isClock && validClock && !error && (
              <small className="awake-target" aria-live="polite">
                {validTarget && !expired ? (
                  <>
                    {t("将于")}{" "}
                    <strong>
                      {date === today ? t("今天") : t("明天")} {date} {endTime}
                    </strong>{" "}
                    {t("结束 · 约")}{" "}
                    {duration(Math.ceil((deadline - now) / 60000))}
                  </>
                ) : (
                  t("结束时间已过或无效，请重新选择")
                )}
              </small>
            )}
          </div>
        )}
        {status?.batteryWarning && (
          <small className="awake-warning" role="note">
            {t("正在使用电池，不限时唤醒会增加耗电。")}
          </small>
        )}
        {!active && status?.lastEnd && (
          <small className="awake-last">
            {t("上次结束 ·")} {status.lastEnd.at} · {t(status.lastEnd.reason)}
          </small>
        )}
        {(error || status?.error) && (
          <FailureNotice message={t(error || status?.error || "")} />
        )}
      </div>
      <div className="awake-defaults" data-setting="awake-defaults">
        <label>
          {t("默认唤醒模式")}
          <ModeSelect
            label={t("默认唤醒模式")}
            mode={prefs.mode}
            change={(mode) => patch({ mode })}
          />
        </label>
        <label>
          {t("默认持续时间")}
          <Select
            aria-label={t("默认持续时间")}
            value={prefs.minutes}
            onChange={(e) => patch({ minutes: Number(e.target.value) })}
          >
            {durations.map((n) => (
              <option key={n} value={n}>
                {duration(n)}
              </option>
            ))}
          </Select>
        </label>
        <label data-setting="awake-lock">
          {t("锁屏后")}
          <Select
            aria-label={t("锁屏后")}
            value={prefs.onLock}
            onChange={(e) =>
              patch({ onLock: e.target.value as AwakePreferences["onLock"] })
            }
          >
            <option value="keep">{t("保持当前模式")}</option>
            <option value="system">{t("仅保持 Mac 运行")}</option>
            <option value="stop">{t("结束保持唤醒")}</option>
          </Select>
        </label>
      </div>
      <div className="awake-options">
        <label data-setting="awake-indicator">
          <input
            type="checkbox"
            checked={prefs.indicator}
            onChange={(e) => patch({ indicator: e.target.checked })}
          />
          {t("菜单栏唤醒标识")}
        </label>
        <label data-setting="awake-remind">
          <input
            type="checkbox"
            checked={prefs.remind}
            onChange={(e) => patch({ remind: e.target.checked })}
          />
          {t("结束前 1 分钟提醒")}
        </label>
        <label data-setting="awake-expiry">
          <input
            type="checkbox"
            checked={prefs.notifyOnExpiry}
            onChange={(e) => patch({ notifyOnExpiry: e.target.checked })}
          />
          {t("自然到期后提醒")}
        </label>
        <label data-setting="awake-long">
          <input
            type="checkbox"
            checked={prefs.longReminder}
            onChange={(e) => patch({ longReminder: e.target.checked })}
          />
          {t("不限时唤醒满 4 小时提醒")}
        </label>
        <label data-setting="awake-unplug">
          <input
            type="checkbox"
            checked={prefs.stopOnUnplug}
            onChange={(e) => patch({ stopOnUnplug: e.target.checked })}
          />
          {t("断开电源后自动结束")}
        </label>
        <div data-setting="awake-protect">
          <label>
            <input
              type="checkbox"
              checked={prefs.protect}
              onChange={(e) => patch({ protect: e.target.checked })}
            />
            {t("低电量保护")}
          </label>
          <Select
            aria-label={t("低电量阈值")}
            disabled={!prefs.protect}
            value={prefs.threshold}
            onChange={(e) => patch({ threshold: Number(e.target.value) })}
          >
            {Array.from({ length: 10 }, (_, i) => (i + 1) * 5).map((n) => (
              <option key={n} value={n}>
                {n}%
              </option>
            ))}
          </Select>
        </div>
      </div>
      <small>
        {t(
          "默认模式和时长用于下次开启，其他选项保存后立即生效。低电量保护仅在使用电池时自动结束唤醒。",
        )}
      </small>
    </section>
  );
}
