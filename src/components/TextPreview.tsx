import { t, locale } from "../lib/i18n";
import { Copy } from "lucide-react";
import { useMemo, useState, useRef } from "react";
import type { ClipboardPreview } from "../types";
import { LargeTextPreview, usePreviewText } from "./LargeTextPreview";
export function TextPreview({
  preview,
  copyLabel = t("复制全部"),
  disabled = false,
  shortcut = true,
  onCopy,
}: {
  preview: ClipboardPreview;
  copyLabel?: string;
  disabled?: boolean;
  shortcut?: boolean;
  onCopy: (selection?: string) => Promise<void>;
}) {
  const {
    content,
    characters,
    lines,
    large: localLarge,
  } = usePreviewText(preview.text ?? "");
  const large = localLarge || (preview.pageCount ?? 1) > 1;
  const [selection, setSelection] = useState("");
  const gutter = useRef<HTMLDivElement>(null);
  const stats =
    (preview.characters ?? characters).toLocaleString(locale()) +
    t(" 个字符 · ") +
    (preview.lines ?? lines).toLocaleString(locale()) +
    t(" 行");
  const gutterWidth = Math.max(2, String(lines).length) * 8 + 22;
  const numbers = useMemo(
    () =>
      large
        ? null
        : content.split("\n").map((line, i) => (
            <div key={i} data-line={line}>
              <span className="clipboard-preview-line-number">{i + 1}</span>
            </div>
          )),
    [content, large],
  );
  return (
    <>
      {large ? (
        <LargeTextPreview
          initial={preview}
          content={content}
          lines={lines}
          onSelection={setSelection}
        />
      ) : (
        <div
          className="quick-text-view"
          style={{ "--gutter": gutterWidth + "px" } as React.CSSProperties}
        >
          <div className="quick-line-numbers" aria-hidden="true" ref={gutter}>
            {numbers}
          </div>
          <textarea
            className="quick-text"
            onScroll={({ currentTarget }) => {
              if (gutter.current)
                gutter.current.scrollTop = currentTarget.scrollTop;
            }}
            aria-label={t("剪贴板文本")}
            readOnly
            value={content}
            spellCheck={false}
            onSelect={({ currentTarget: field }) =>
              setSelection(
                field.value.slice(field.selectionStart, field.selectionEnd),
              )
            }
          />
        </div>
      )}
      <footer>
        <span>{stats}</span>
        <button
          className="quick-selection"
          disabled={disabled || !selection}
          onClick={() => void onCopy(selection)}
        >
          {t("复制选中")}
        </button>
        <button
          className="quick-copy"
          disabled={disabled}
          onClick={() => void onCopy()}
        >
          <Copy size={14} />
          {copyLabel}
          {shortcut && <kbd>↵</kbd>}
        </button>
      </footer>
    </>
  );
}
