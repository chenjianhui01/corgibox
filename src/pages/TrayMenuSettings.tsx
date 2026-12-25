import { t } from "../lib/i18n";
import { trayMenuItems as items } from "../lib/settingsSearch";
const ids = items.map(([id]) => id);

export function TrayMenuSettings({
  hidden = [],
  onChange,
}: {
  hidden: string[];
  onChange: (hidden: string[]) => void;
}) {
  const selected = ids.filter((id) => !hidden.includes(id)).length;
  return (
    <div
      data-setting="tray-menu"
      className="tray-menu"
      role="group"
      aria-labelledby="tray-menu-title"
    >
      <div className="tray-menu-heading">
        <strong id="tray-menu-title">{t("右键菜单")}</strong>
        <span aria-live="polite">
          {t("已选")} {selected}/{items.length} {t("项")}
        </span>
        <button
          type="button"
          disabled={selected === items.length}
          onClick={() => onChange([])}
        >
          {t("全部显示")}
        </button>
        <button
          type="button"
          disabled={!selected}
          onClick={() => onChange([...ids])}
        >
          {t("全部隐藏")}
        </button>
      </div>
      <div className="tray-menu-items">
        {items.map(([id, label]) => (
          <label key={id} data-setting={`tray-${id}`}>
            <input
              type="checkbox"
              checked={!hidden.includes(id)}
              onChange={(e) => {
                const show = e.currentTarget.checked;
                onChange(
                  ids.filter((key) =>
                    key === id ? !show : hidden.includes(key),
                  ),
                );
              }}
            />
            {t(label)}
          </label>
        ))}
      </div>
      <p>{t("“设置”和“退出柯基盒”始终显示。隐藏菜单项不影响快捷键。")}</p>
    </div>
  );
}
