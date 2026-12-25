import { t } from "../lib/i18n";
import {
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useState } from "react";
import { Select } from "./Controls";

const sizes = [20, 50, 100];

export function usePageSize(key: string, fallback: number) {
  const [size, setSize] = useState(() => {
    const value = Number(localStorage.getItem(key));
    return sizes.includes(value) ? value : fallback;
  });
  return [
    size,
    (next: number) => {
      localStorage.setItem(key, String(next));
      setSize(next);
    },
  ] as const;
}

interface PaginationProps {
  settingId?: string;
  label: string;
  page: number;
  size: number;
  total: number;
  counting?: boolean;
  busy?: boolean;
  showTotal?: boolean;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
}

export function Pagination({
  settingId,
  label,
  page,
  size,
  total,
  counting = false,
  busy = false,
  showTotal = false,
  onPage,
  onSize,
}: PaginationProps) {
  const last = Math.max(1, Math.ceil(total / size));
  const [draft, setDraft] = useState<string | null>(null);
  const disabled = busy || counting;
  const go = (next: number) => {
    setDraft(null);
    if (
      !disabled &&
      Number.isInteger(next) &&
      next >= 1 &&
      next <= last &&
      next !== page
    )
      onPage(next);
  };
  return (
    <nav
      data-setting={settingId}
      className="activity-pagination"
      aria-label={label}
    >
      {showTotal && (
        <span aria-live="polite">
          {counting ? t("正在统计…") : t("共 ") + total + t(" 条")}
        </span>
      )}
      <label>
        {t("每页")}
        <Select
          wrapperClass="page-size-select"
          className="icon-text-button"
          aria-label={t("每页记录数")}
          value={size}
          disabled={busy}
          onChange={(e) => onSize(Number(e.target.value))}
        >
          {sizes.map((n) => (
            <option key={n} value={n}>
              {n} {t("条")}
            </option>
          ))}
        </Select>
      </label>
      <div>
        <button
          type="button"
          aria-label={t("首页")}
          title={t("首页")}
          className="icon-text-button page-edge"
          disabled={disabled || page <= 1}
          onClick={() => go(1)}
        >
          <ChevronFirst size={16} />
        </button>
        <button
          type="button"
          className="icon-text-button"
          disabled={disabled || page <= 1}
          onClick={() => go(page - 1)}
        >
          <ChevronLeft size={15} />
          {t("上一页")}
        </button>
        <form
          className="page-jump"
          onSubmit={(e) => {
            e.preventDefault();
            go(Number(draft ?? page));
          }}
        >
          {t("第")}
          <input
            type="number"
            aria-label={t("跳转页码")}
            title={t("输入页码，按回车跳转")}
            disabled={disabled || last === 1}
            min={1}
            max={last}
            value={draft ?? page}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.currentTarget.blur();
                setDraft(null);
              }
            }}
          />
          / {counting ? "…" : last} {t("页")}
        </form>
        <button
          type="button"
          className="icon-text-button"
          disabled={disabled || page >= last}
          onClick={() => go(page + 1)}
        >
          {t("下一页")}
          <ChevronRight size={15} />
        </button>
        <button
          type="button"
          aria-label={t("末页")}
          title={t("末页")}
          className="icon-text-button page-edge"
          disabled={disabled || page >= last}
          onClick={() => go(last)}
        >
          <ChevronLast size={16} />
        </button>
      </div>
    </nav>
  );
}
