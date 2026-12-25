import { t, locale } from "../lib/i18n";
import { CornerDownLeft, Search, X } from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  searchSettings,
  tabNames,
  type SettingTarget,
  type SearchContext,
} from "../lib/settingsSearch";
import { useSearchHighlight } from "./SearchHighlight";

interface Props extends SearchContext {
  active: boolean;
  disabled: boolean;
  onSelect: (target: SettingTarget) => void;
}

export function SettingsSearch({
  active,
  disabled,
  shortcuts,
  diagnostics,
  canRetry,
  canClearKey,
  onSelect,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const highlight = useSearchHighlight(query);
  const language = locale();
  const results = useMemo(
    () =>
      searchSettings(query, { diagnostics, shortcuts, canRetry, canClearKey }),
    [language, query, diagnostics, shortcuts, canRetry, canClearKey],
  );
  const current = Math.min(cursor, results.length - 1);
  const open = active && !disabled && !!query.trim();
  function update(text: string) {
    setQuery(text);
    setCursor(0);
    if (panel.current) panel.current.scrollTop = 0;
  }
  function close() {
    update("");
    input.current?.blur();
  }
  function choose(index: number) {
    const result = results[index];
    if (!result || !open) return;
    close();
    onSelect({ id: result.id, tab: result.tab });
  }
  useEffect(() => {
    if (!active || disabled) {
      setQuery("");
      setCursor(0);
      return;
    }
    const find = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "f"
      )
        return;
      event.preventDefault();
      const content = input.current?.closest(".content");
      if (content) content.scrollTop = 0;
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    };
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, [active, disabled]);
  return (
    <div className="settings-finder">
      <div className="settings-search">
        <Search size={15} aria-hidden />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={t("搜索设置")}
          placeholder={t("搜索设置")}
          autoComplete="off"
          spellCheck={false}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={
            open && current >= 0 ? listId + "-" + current : undefined
          }
          disabled={disabled}
          value={query}
          onChange={(e) => update(e.target.value)}
          onBlur={() => update("")}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
              return;
            }
            if (!open) return;
            if (e.key === "Enter") {
              e.preventDefault();
              choose(current);
            } else if (
              results.length &&
              (e.key === "ArrowDown" || e.key === "ArrowUp")
            ) {
              e.preventDefault();
              const next =
                (current + (e.key === "ArrowDown" ? 1 : -1) + results.length) %
                results.length;
              setCursor(next);
              document
                .getElementById(listId + "-" + next)
                ?.scrollIntoView?.({ block: "nearest" });
            }
          }}
        />
        {query ? (
          <button
            type="button"
            aria-label={t("清空设置搜索")}
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              update("");
              input.current?.focus();
            }}
          >
            <X size={14} />
          </button>
        ) : (
          <kbd>⌘ F</kbd>
        )}
      </div>
      {open && (
        <div
          className="settings-results"
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="settings-results-count" aria-live="polite">
            {results.length
              ? t("找到 ") + results.length + t(" 项设置")
              : t("未找到匹配的设置")}
          </div>
          <div
            id={listId}
            ref={panel}
            role="listbox"
            aria-label={t("设置搜索结果")}
          >
            {results.map((item, index) => {
              const category = t(tabNames[item.tab]);
              const info = [item.section, item.hint]
                .filter(Boolean)
                .join(" · ");
              return (
                <Fragment key={item.id}>
                  {results[index - 1]?.tab !== item.tab && (
                    <div className="settings-result-group" role="presentation">
                      {highlight(category)}
                    </div>
                  )}
                  <div
                    role="option"
                    id={listId + "-" + index}
                    aria-selected={index === current}
                    aria-label={[category, item.section, item.label]
                      .filter(Boolean)
                      .join(" · ")}
                    onMouseMove={() => setCursor(index)}
                    onClick={() => choose(index)}
                  >
                    <span>{highlight(item.label)}</span>
                    {info && <small>{highlight(info)}</small>}
                    {index === current && (
                      <CornerDownLeft size={14} aria-hidden />
                    )}
                  </div>
                </Fragment>
              );
            })}
          </div>
          {results.length ? (
            <div className="settings-results-help">
              <span>{t("↑ ↓ 选择")}</span>
              <span>{t("回车跳转")}</span>
              <span>{t("Esc 关闭")}</span>
            </div>
          ) : (
            <p>{t("试试“录屏”“黑名单”或“容量预警”")}</p>
          )}
        </div>
      )}
    </div>
  );
}
