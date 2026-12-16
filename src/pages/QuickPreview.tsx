import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  Image as ImageIcon,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getClipboardPreview } from "../lib/tauri";
import type { ActivityRecord, ClipboardPreview } from "../types";
import { QuickImagePreview } from "./QuickImagePreview";

interface QuickPreviewProps {
  item: ActivityRecord;
  index: number;
  total: number;
  error: string;
  onBack: () => void;
  onClose: () => Promise<void>;
  onStep: (delta: number) => void;
  onCopy: (selection?: string) => Promise<void>;
}

export function QuickPreview({
  item,
  index,
  total,
  error,
  onBack,
  onClose,
  onStep,
  onCopy,
}: QuickPreviewProps) {
  const [preview, setPreview] = useState<ClipboardPreview | null>(null);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let stale = false;
    void getClipboardPreview(item.id)
      .then((result) => {
        if (!stale) setPreview(result);
      })
      .catch((reason) => {
        if (!stale) setFailure(String(reason));
      });
    return () => {
      stale = true;
    };
  }, [item.id]);

  const image = preview ? preview.contentType === "image" : item.text == null;
  const Icon = image ? ImageIcon : FileText;
  return (
    <>
      <header>
        <button onClick={onBack}>
          <ArrowLeft size={16} />
          返回列表
        </button>
        <span className="quick-heading">
          <Icon size={16} />
          {image ? "图片预览" : "文本预览"}
        </span>
        <span className="quick-source">{item.sourceAppName}</span>
        <nav aria-label="切换预览">
          <button
            aria-label="上一条"
            title="上一条 · ←"
            disabled={index === 0}
            onClick={() => onStep(-1)}
          >
            <ChevronLeft size={17} />
          </button>
          <span>
            {index + 1} / {total}
          </span>
          <button
            aria-label="下一条"
            title="下一条 · →"
            disabled={index + 1 === total}
            onClick={() => onStep(1)}
          >
            <ChevronRight size={17} />
          </button>
        </nav>
        <button aria-label="关闭快速面板" onClick={() => void onClose()}>
          <X size={17} />
        </button>
      </header>
      {error && (
        <div className="quick-copy-error" role="alert">
          {error}
        </div>
      )}
      {failure ? (
        <p className="quick-message" role="alert">
          {failure}
        </p>
      ) : !preview ? (
        <p className="quick-message" role="status">
          正在读取…
        </p>
      ) : preview.imagePath ? (
        <QuickImagePreview
          path={preview.imagePath}
          onCopy={() => void onCopy()}
        />
      ) : (
        <TextPreview text={preview.text ?? ""} onCopy={onCopy} />
      )}
    </>
  );
}

function TextPreview({
  text,
  onCopy,
}: {
  text: string;
  onCopy: QuickPreviewProps["onCopy"];
}) {
  // 与 textarea 的换行规则一致，选区偏移始终基于实际展示的文字。
  const content = useMemo(() => text.replace(/\r\n?/g, "\n"), [text]);
  const [selection, setSelection] = useState("");
  const gutter = useRef<HTMLDivElement>(null);
  const { stats, numbers, gutterWidth } = useMemo(() => {
    let characters = 0;
    for (const _ of content) characters++;
    const lines = content ? content.split("\n") : [];
    return {
      stats:
        characters.toLocaleString("zh-CN") +
        " 个字符 · " +
        lines.length.toLocaleString("zh-CN") +
        " 行",
      gutterWidth: Math.max(2, String(lines.length).length) * 8 + 22,
      // 用与正文相同的排版计算每行高度，自动折行不增加行号。
      numbers: lines.map((line, i) => (
        <div key={i} data-line={line}>
          <span>{i + 1}</span>
        </div>
      )),
    };
  }, [content]);
  return (
    <>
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
          aria-label="剪贴板文本"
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
      <footer>
        <span>{stats}</span>
        <button
          className="quick-selection"
          disabled={!selection}
          onClick={() => void onCopy(selection)}
        >
          复制选中
        </button>
        <button className="quick-copy" onClick={() => void onCopy()}>
          <Copy size={14} />
          复制全部<kbd>↵</kbd>
        </button>
      </footer>
    </>
  );
}
