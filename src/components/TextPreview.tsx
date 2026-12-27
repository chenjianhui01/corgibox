import { t, locale } from "../lib/i18n";
import { Copy } from "lucide-react";
import { useMemo, useState, useRef, useEffect } from "react";
import type { ClipboardPreview } from "../types";
import { getClipboardPreview } from "../lib/tauri";
import { LargeTextPreview, usePreviewText } from "./LargeTextPreview";
export function TextPreview({
  preview: source,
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
  const [preview, showPreview] = useState(source);
  const [finding, find] = useState(false);
  const [term, setTerm] = useState(source.search ?? "");
  const [pending, setPending] = useState(false);
  const findTicket = useRef(0);
  const [notice, setNotice] = useState("");
  const [revision, update] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopImmediatePropagation();
        find(true);
        requestAnimationFrame(() => {
          input.current?.focus();
          input.current?.select();
        });
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  const {
    content,
    characters,
    lines,
    large: localLarge,
  } = usePreviewText(preview.text ?? "");
  const large = !!preview.search || localLarge || (preview.pageCount ?? 1) > 1;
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
  const locate = async (previous = false) => {
    if (!term.trim()) return;
    const ticket = ++findTicket.current;
    const phrase = term.trim();
    const cursor =
      preview.search?.trim() === phrase
        ? (preview.matchOffset ?? undefined)
        : undefined;
    setPending(true);
    setNotice("");
    try {
      const next =
        cursor === undefined && !previous
          ? await getClipboardPreview(source.id, 0, phrase)
          : await getClipboardPreview(source.id, 0, phrase, cursor, previous);
      if (ticket !== findTicket.current) return;
      if (
        next.matchOffset === null ||
        (next.matchOffset === undefined &&
          !phrase
            .split(/\s+/)
            .some((word) =>
              next.text?.toLowerCase().includes(word.toLowerCase()),
            ))
      ) {
        setNotice(t("未找到匹配文字"));
        return;
      }
      if (cursor !== undefined && cursor === next.matchOffset)
        setNotice(t("仅一处匹配"));
      setSelection("");
      showPreview(next);
      update((v) => v + 1);
    } catch (e) {
      if (ticket === findTicket.current) setNotice(t("读取预览页失败，请重试"));
    } finally {
      if (ticket === findTicket.current) setPending(false);
    }
  };
  const stopFind = () => {
    findTicket.current++;
    setPending(false);
    find(false);
  };
  return (
    <>
      {finding && (
        <form
          className="text-page-controls preview-find"
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              stopFind();
            }
            if (e.key === "Enter" && e.target === input.current) {
              e.preventDefault();
              void locate(e.shiftKey);
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void locate();
          }}
        >
          <input
            ref={input}
            autoFocus
            type="search"
            aria-label={t("在正文中查找")}
            placeholder={t("在正文中查找")}
            value={term}
            onChange={(e) => {
              findTicket.current++;
              setPending(false);
              setNotice("");
              setTerm(e.target.value);
            }}
          />
          <span role="status">{notice}</span>
          <button
            type="button"
            disabled={pending || !term.trim()}
            onClick={() => void locate(true)}
            aria-label={t("上一处")}
            title={t("上一处") + " ⇧↵"}
          >
            ↑
          </button>
          <button
            disabled={pending || !term.trim()}
            aria-label={t("下一处")}
            title={t("下一处") + " ↵"}
          >
            ↓
          </button>
          <button type="button" onClick={stopFind}>
            {t("关闭")}
          </button>
        </form>
      )}
      {large ? (
        <LargeTextPreview
          key={revision}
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
          type="button"
          aria-label={t("在正文中查找")}
          title="⌘F"
          onClick={() => find(!finding)}
        >
          ⌘F
        </button>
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
