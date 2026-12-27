import { useState } from "react";
import { applyAppearance } from "../lib/appearance";
import { t } from "../lib/i18n";
import { Select } from "./Controls";
const views = [
  ["all", "全部记录"],
  ["capture", "截图"],
  ["clipboard", "剪贴板"],
  ["favorites", "收藏"],
] as const;
const flags = [
  ["groups", "时间分组"],
  ["icons", "来源图标"],
  ["times", "显示记录时间"],
] as const;
export function AppearanceSettings() {
  const [, refresh] = useState(0);
  const set = (key: string, value: string) => {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    applyAppearance();
    refresh((v) => v + 1);
  };
  return (
    <>
      <section
        className="settings-section appearance-section"
        data-setting="theme"
      >
        <label>
          {t("外观模式")}
          <Select
            value={localStorage.getItem("theme") || "system"}
            onChange={(e) => set("theme", e.target.value)}
          >
            <option value="system">{t("跟随系统")}</option>
            <option value="light">{t("浅色")}</option>
            <option value="dark">{t("深色")}</option>
          </Select>
        </label>
        <p>{t("外观更改即时生效，历史视图按分类记忆。")}</p>
      </section>
      <section
        className="settings-section appearance-section"
        data-setting="history-layout"
      >
        <h2>{t("历史布局")}</h2>
        <label>
          {t("网格密度")}
          <Select
            value={localStorage.getItem("grid-density") || "regular"}
            onChange={(e) => set("grid-density", e.target.value)}
          >
            <option value="compact">{t("紧凑")}</option>
            <option value="regular">{t("标准")}</option>
            <option value="large">{t("大卡片")}</option>
          </Select>
        </label>
        {views.map(([id, name]) => (
          <label key={id}>
            {t(name)}
            <Select
              value={
                localStorage.getItem("layout-" + id) ??
                (id === "capture" ? "grid" : "list")
              }
              onChange={(e) => set("layout-" + id, e.target.value)}
            >
              <option value="list">{t("列表")}</option>
              <option value="grid">{t("网格")}</option>
            </Select>
          </label>
        ))}
        <div>
          {flags.map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={localStorage.getItem("history-" + key) !== "off"}
                onChange={(e) =>
                  set("history-" + key, e.target.checked ? "" : "off")
                }
              />
              {t(label)}
            </label>
          ))}
        </div>
      </section>
      <button
        className="icon-text-button"
        onClick={() => {
          for (const key of [
            "theme",
            "grid-density",
            ...views.map(([key]) => "layout-" + key),
            ...flags.map(([key]) => "history-" + key),
          ])
            localStorage.removeItem(key);
          applyAppearance();
          refresh((v) => v + 1);
        }}
      >
        {t("恢复本页默认")}
      </button>
    </>
  );
}
