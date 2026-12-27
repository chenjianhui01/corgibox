import { t, locale } from "../lib/i18n";
import type { ClipboardPreview } from "../types";
import { getClipboardPreview } from "../lib/tauri";
import { Select, FailureNotice } from "./Controls";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

export function usePreviewText(text: string) {
  return useMemo(() => {
    const content = text.replace(/\r\n?/g, "\n");
    let characters = 0,
      lines = content ? 1 : 0;
    for (const char of content) {
      characters++;
      if (char === "\n") lines++;
    }
    return {
      content,
      characters,
      lines,
      large: lines > 1000 || content.length > 98304,
    };
  }, [text]);
}

// 超大正文只排版当前页，优先在换行处分割，单行过长时保留原行号。
function pagesFor(content: string) {
  const pages = [{ offset: 0, line: 1 }];
  let line = 1,
    breakAt = 0;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === "\n") {
      line++;
      breakAt = i + 1;
    }
    const start = pages[pages.length - 1];
    if (line - start.line >= 2000 || i + 1 - start.offset >= 98304) {
      const end = breakAt > start.offset ? breakAt : i + 1;
      if (
        end < content.length &&
        !(end === i + 1 && /[\uD800-\uDBFF]/.test(content[i]))
      ) {
        pages.push({ offset: end, line });
      }
    }
  }
  return pages;
}

interface Props {
  content: string;
  lines: number;
  onSelection?: (value: string) => void;
  search?: string;
  hit?: ClipboardPreview;
}
export function LargeTextPreview({
  content,
  lines,
  onSelection,
  initial,
}: Props & { initial: ClipboardPreview }) {
  const remote = (initial.pageCount ?? 1) > 1 || initial.matchOffset != null;
  const pages = useMemo(
    () => (remote ? [] : pagesFor(content)),
    [remote, content],
  );
  const [chunk, setChunk] = useState(initial);
  const [localPage, setLocalPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = remote ? initial.pageCount! : pages.length;
  const page = remote ? (chunk.page ?? 0) : localPage;
  const firstLine = remote ? (chunk.firstLine ?? 1) : pages[page].line;
  const next = pages[page + 1]?.offset;
  const slice = remote
    ? (chunk.text ?? "").replace(/\r\n?/g, "\n")
    : content.slice(pages[page].offset, next);
  const go = async (index: number) => {
    if (busy || index === page) return;
    onSelection?.("");
    setError("");
    if (!remote) {
      setLocalPage(index);
      return;
    }
    setBusy(true);
    try {
      setChunk(
        index === (initial.page ?? 0)
          ? initial
          : await getClipboardPreview(initial.id, index),
      );
      onSelection?.("");
    } catch (e) {
      setError(t("读取预览页失败：") + String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="large-preview" aria-busy={busy}>
      {count > 1 && (
        <div className="text-page-controls">
          <span>
            {busy
              ? t("正在读取…")
              : t("大文本分段预览 · 第 ") +
                firstLine.toLocaleString(locale()) +
                t(" 行起")}
          </span>
          <button disabled={busy || !page} onClick={() => void go(page - 1)}>
            {t("上一页")}
          </button>
          <Select
            disabled={busy}
            aria-label={t("预览页码")}
            value={page}
            onChange={(e) => void go(Number(e.target.value))}
          >
            {Array.from({ length: count }, (_, i) => (
              <option key={i} value={i}>
                {i + 1} / {count}
              </option>
            ))}
          </Select>
          <button
            disabled={busy || page + 1 >= count}
            onClick={() => void go(page + 1)}
          >
            {t("下一页")}
          </button>
        </div>
      )}
      {error && <FailureNotice message={error} />}
      <TextPage
        key={page}
        search={initial.search}
        hit={chunk}
        content={page + 1 < count ? slice.replace(/\n$/, "") : slice}
        lines={initial.lines ?? lines}
        firstLine={firstLine}
        onSelection={onSelection}
      />
    </div>
  );
}

// 可视区外每块只保留一份计算折行高度的文本，保留页内原生跨块选择。
const blockSize = 96;
function TextPage({
  search,
  hit,
  content,
  lines,
  firstLine,
  onSelection,
}: Props & { firstLine: number }) {
  const gutter = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [visible, setVisible] = useState([0, 1]);
  const blocks = useMemo(() => {
    const result: string[] = [];
    let start = 0,
      count = 0;
    for (let i = 0; i < content.length; i++) {
      if (content[i] === "\n" && ++count === blockSize) {
        result.push(content.slice(start, i));
        start = i + 1;
        count = 0;
      }
    }
    result.push(content.slice(start));
    return result;
  }, [content]);
  useLayoutEffect(() => {
    const root = gutter.current!,
      input = field.current!;
    input.scrollTop = 0;
    const sync = () => {
      const top = input.scrollTop;
      root.scrollTop = top;
      // 按实际排版后的块高度定位，避免超长行、空行改变后续编号。
      let lo = 0,
        hi = root.children.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if ((root.children[mid] as HTMLElement).offsetTop <= top) lo = mid;
        else hi = mid;
      }
      const first = Math.max(0, lo - 1);
      const last = lo + 1 + Math.ceil(input.clientHeight / (26 * blockSize));
      setVisible((old) =>
        old[0] === first && old[1] === last ? old : [first, last],
      );
    };
    if (search) {
      const terms = search.trim().split(/\s+/).filter(Boolean).slice(0, 32);
      const pattern = terms
        .map((v) => v.replace(/[.*+?^$()|{}\[\]\\]/g, "\\$&"))
        .join("|");
      const match =
        hit?.matchOffset != null &&
        hit.matchStart != null &&
        hit.matchEnd != null
          ? {
              index: hit.matchStart,
              0: content.slice(hit.matchStart, hit.matchEnd),
            }
          : pattern && new RegExp(pattern, "iu").exec(content);
      if (match) {
        if (!document.activeElement?.closest(".preview-find"))
          input.focus({ preventScroll: true });
        input.setSelectionRange(match.index, match.index + match[0].length);
        const mirror = document.createElement("div");
        mirror.dataset.line = content.slice(0, match.index) + "\u200b";
        root.appendChild(mirror);
        input.scrollTop = Math.max(
          0,
          mirror.offsetHeight - input.clientHeight / 2,
        );
        mirror.remove();
      }
    }
    sync();
    input.addEventListener("scroll", sync, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(input);
    return () => {
      observer?.disconnect();
      input.removeEventListener("scroll", sync);
    };
  }, [content, search, hit]);
  return (
    <div
      className="quick-text-view"
      style={
        {
          "--gutter": Math.max(2, String(lines).length) * 8 + 22 + "px",
        } as React.CSSProperties
      }
    >
      <div className="quick-line-numbers" aria-hidden="true" ref={gutter}>
        {blocks.map((block, index) =>
          index >= visible[0] && index <= visible[1] ? (
            <div key={index} className="visible-lines">
              {block.split("\n").map((line, i) => (
                <div key={i} data-line={line}>
                  <span>{index * blockSize + i + firstLine}</span>
                </div>
              ))}
            </div>
          ) : (
            <div
              key={index}
              data-line={block.endsWith("\n") ? block + "\u200b" : block}
            />
          ),
        )}
      </div>
      <textarea
        ref={field}
        className="quick-text"
        aria-label={t("剪贴板文本")}
        readOnly
        spellCheck={false}
        value={content}
        onSelect={({ currentTarget: f }) =>
          onSelection?.(content.slice(f.selectionStart, f.selectionEnd))
        }
      />
    </div>
  );
}
