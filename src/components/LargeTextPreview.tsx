import { ChevronDown } from "lucide-react";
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
}
export function LargeTextPreview({ content, lines, onSelection }: Props) {
  const pages = useMemo(() => pagesFor(content), [content]);
  const [requested, setPage] = useState(0);
  const page = Math.min(requested, pages.length - 1);
  const { offset, line } = pages[page];
  const next = pages[page + 1]?.offset;
  const slice = content.slice(
    offset,
    next && content[next - 1] === "\n" ? next - 1 : next,
  );
  const go = (index: number) => {
    onSelection?.("");
    setPage(index);
  };
  return (
    <div className="large-preview">
      {pages.length > 1 && (
        <div className="text-page-controls">
          <span>大文本分段预览 · 第 {line.toLocaleString("zh-CN")} 行起</span>
          <button onClick={() => go(page - 1)} disabled={!page}>
            上一页
          </button>
          <span className="settings-select">
            <select
              aria-label="预览页码"
              value={page}
              onChange={(e) => go(Number(e.target.value))}
            >
              {pages.map((p, i) => (
                <option value={i} key={p.offset}>
                  {i + 1} / {pages.length}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" size={14} />
          </span>
          <button onClick={() => go(page + 1)} disabled={!next}>
            下一页
          </button>
        </div>
      )}
      <TextPage
        key={offset}
        content={slice}
        lines={lines}
        firstLine={line}
        onSelection={onSelection}
      />
    </div>
  );
}

// 可视区外每块只保留一份计算折行高度的文本，保留页内原生跨块选择。
const blockSize = 96;
function TextPage({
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
    sync();
    input.addEventListener("scroll", sync, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(input);
    return () => {
      observer?.disconnect();
      input.removeEventListener("scroll", sync);
    };
  }, [content]);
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
        aria-label="剪贴板文本"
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
