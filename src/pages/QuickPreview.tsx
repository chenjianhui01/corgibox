import {
  LargeTextPreview,
  usePreviewText,
} from "../components/LargeTextPreview";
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
  const { content, characters, lines, large } = usePreviewText(text);
  const [selection, setSelection] = useState("");
  const gutter = useRef<HTMLDivElement>(null);
  const stats =
    characters.toLocaleString("zh-CN") +
    " 个字符 · " +
    lines.toLocaleString("zh-CN") +
    " 行";
  const gutterWidth = Math.max(2, String(lines).length) * 8 + 22;
  const numbers = useMemo(
    () =>
      large
        ? null
        : content.split("\n").map((line, i) => (
            <div key={i} data-line={line}>
              <span>{i + 1}</span>
            </div>
          )),
    [content, large],
  );
  return (
    <>
      {large ? (
        <LargeTextPreview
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
      )}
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
