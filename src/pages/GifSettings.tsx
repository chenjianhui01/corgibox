import { useState } from "react";
import { Select } from "../components/Controls";
import { t } from "../lib/i18n";
import type { AppSettings } from "../types";
import { defaultAppSettings } from "../lib/tauri";

type Options = NonNullable<AppSettings["gif"]>;
const choices = [
  ["fps", "录制帧率", [5, 8, 10], "FPS"],
  ["seconds", "最大录制时长", [10, 15, 30], "s"],
  ["maxEdge", "最大输出长边", [640, 960, 1280], "px"],
  ["maxMiB", "文件大小上限（约）", [0, 5, 10, 20, 50], "MiB"],
  ["countdown", "开始倒计时", [0, 3, 5], "s"],
] as const;
const switches = [
  ["cursor", "显示鼠标指针"],
  ["history", "将 GIF 保存到历史记录"],
  ["preview", "录制结束后打开预览"],
  ["copy", "自动复制 GIF"],
] as const;
export function GifSettings({
  options,
  change,
}: {
  options?: Options;
  change: (next: Options) => void;
}) {
  const opts = options ?? defaultAppSettings.gif!;
  const presets = [
    ["轻量", 5, 640],
    ["均衡", 8, 960],
    ["高清", 10, 1280],
  ] as const;
  const [custom, setCustom] = useState(false);
  const preset = presets.find(
    ([, fps, edge]) => fps === opts.fps && edge === opts.maxEdge,
  );
  const advanced = custom || !preset;
  return (
    <section
      className="settings-section gif-settings"
      data-setting="gif-recording"
    >
      <h2>{t("GIF 录制")}</h2>
      <small>{t("保存设置后应用于下次录制。仅录制选区画面，不含声音。")}</small>
      <div className="gif-presets" role="group" aria-label={t("录制质量")}>
        {presets.map(([title, fps, maxEdge]) => (
          <button
            type="button"
            key={title}
            aria-pressed={!advanced && preset?.[0] === title}
            onClick={() => {
              setCustom(false);
              change({ ...opts, fps, maxEdge });
            }}
          >
            {t(title)}
            <small>
              {fps} FPS · {maxEdge} px
            </small>
          </button>
        ))}
        <button
          type="button"
          aria-pressed={advanced}
          onClick={() => setCustom(true)}
        >
          {t("自定义")}
        </button>
      </div>
      <div className="gif-choices">
        {choices
          .filter(([key]) => advanced || !(key === "fps" || key === "maxEdge"))
          .map(([key, title, values, unit]) => (
            <label key={key}>
              {t(title)}
              <Select
                aria-label={t(title)}
                value={opts[key] ?? 0}
                onChange={(e) =>
                  change({ ...opts, [key]: Number(e.target.value) })
                }
              >
                {values.map((value) => (
                  <option key={value} value={value}>
                    {value ? value + " " + unit : t("关闭")}
                  </option>
                ))}
              </Select>
            </label>
          ))}
        <label>
          {t("暂停快捷键")}
          <Select
            aria-label={t("暂停快捷键")}
            value={opts.pauseKey ?? "Control+Alt+P"}
            onChange={(e) => change({ ...opts, pauseKey: e.target.value })}
          >
            <option value="Control+Alt+P">⌃⌥P</option>
            <option value="Control+Shift+P">⌃⇧P</option>
            <option value="Command+Alt+P">⌘⌥P</option>
            <option value="">{t("关闭")}</option>
          </Select>
        </label>
      </div>
      {!!opts.maxMiB && (
        <small>{t("文件大小限制按已写入的数据估算，保存后可能略大。")}</small>
      )}
      {switches.map(([key, title]) => (
        <label key={key} className="setting-choice">
          <span>
            {t(title)}
            {key === "history" && !opts.history && (
              <small>{t("关闭历史后将始终显示预览，便于另存为文件。")}</small>
            )}
          </span>
          <input
            type="checkbox"
            aria-label={t(title)}
            disabled={key === "preview" && !opts.history}
            checked={opts[key]}
            onChange={(e) =>
              change({
                ...opts,
                [key]: e.target.checked,
                ...(key === "history" && !e.target.checked
                  ? { preview: true }
                  : {}),
              })
            }
          />
        </label>
      ))}
    </section>
  );
}
