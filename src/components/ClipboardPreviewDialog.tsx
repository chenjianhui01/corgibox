import { LargeTextPreview, usePreviewText } from "./LargeTextPreview";
import { Clipboard, Copy, Image as ImageIcon, X } from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { isTauri } from "../lib/tauri";
import type { ActivityRecord, ClipboardPreview } from "../types";

interface ClipboardPreviewDialogProps {
  item: ActivityRecord;
  preview: ClipboardPreview | null;
  loading: boolean;
  error: string;
  onClose: () => void;
  onCopy: () => Promise<boolean>;
}

function formatPreviewTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function ClipboardPreviewDialog({
  item,
  preview,
  loading,
  error,
  onClose,
  onCopy,
}: ClipboardPreviewDialogProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [copyStatus, setCopyStatus] = useState<
    "idle" | "copying" | "copied" | "error"
  >("idle");

  useEffect(() => {
    closeButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const imageSource =
    preview?.imagePath && isTauri() ? convertFileSrc(preview.imagePath) : "";
  const {
    content,
    lines: textLineCount,
    characters,
    large,
  } = usePreviewText(preview?.text ?? "");
  const textLines = large ? [] : content.split("\n");
  const handleCopy = async () => {
    setCopyStatus("copying");
    setCopyStatus((await onCopy()) ? "copied" : "error");
  };

  return (
    <div
      className="clipboard-preview-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        className="clipboard-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="clipboard-preview-title"
        aria-busy={loading}
      >
        <header className="clipboard-preview-header">
          <div className="clipboard-preview-heading">
            <span className="clipboard-preview-icon">
              {preview?.contentType === "image" ? (
                <ImageIcon size={18} />
              ) : (
                <Clipboard size={18} />
              )}
            </span>
            <div>
              <h2 id="clipboard-preview-title">{item.title}</h2>
              <p>
                {preview?.sourceAppName || item.sourceAppName || "来源应用未知"}
                <span>·</span>
                {formatPreviewTime(preview?.createdAt || item.createdAt)}
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            className="clipboard-preview-close"
            type="button"
            aria-label={
              item.kind === "capture" ? "关闭截图预览" : "关闭剪贴板预览"
            }
            title="关闭"
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </header>

        <div className="clipboard-preview-body">
          {loading ? (
            <div className="clipboard-preview-state" aria-live="polite">
              <span className="editor-spinner" />
              <strong>正在读取剪贴板内容</strong>
            </div>
          ) : error ? (
            <div className="clipboard-preview-state error" role="alert">
              <strong>无法预览</strong>
              <span>{error}</span>
            </div>
          ) : preview?.contentType === "text" && large ? (
            <LargeTextPreview content={content} lines={textLineCount} />
          ) : preview?.contentType === "text" ? (
            <div className="clipboard-preview-code">
              {textLines.map((line, index) => (
                <div
                  key={index}
                  className="clipboard-preview-line-row"
                  data-line-number={index + 1}
                >
                  <span
                    className="clipboard-preview-line-number"
                    aria-hidden="true"
                  >
                    {index + 1}
                  </span>
                  <span className="clipboard-preview-line-content">
                    {line || "\u00a0"}
                  </span>
                </div>
              ))}
            </div>
          ) : preview?.contentType === "image" && imageSource ? (
            <div className="clipboard-preview-image">
              <img
                src={imageSource}
                alt={item.kind === "capture" ? "截图预览" : "剪贴板图片预览"}
              />
            </div>
          ) : (
            <div className="clipboard-preview-state">
              <strong>暂无可预览内容</strong>
              <span>记录可能已被清理。</span>
            </div>
          )}
        </div>

        <footer className="clipboard-preview-footer">
          <span>
            {preview?.contentType === "text" && preview.text
              ? `${textLineCount.toLocaleString("zh-CN")} 行 · ${characters.toLocaleString("zh-CN")} 个字符`
              : preview?.contentType === "image"
                ? `${preview.width ?? 0} × ${preview.height ?? 0}`
                : "剪贴板记录"}
          </span>
          <div>
            <button
              type="button"
              className="clipboard-preview-secondary"
              onClick={onClose}
            >
              关闭
            </button>
            <button
              type="button"
              className="clipboard-preview-primary"
              disabled={
                loading ||
                Boolean(error) ||
                !preview ||
                copyStatus === "copying" ||
                copyStatus === "copied"
              }
              onClick={() => void handleCopy()}
            >
              <Copy size={15} />
              {copyStatus === "copying"
                ? "正在复制…"
                : copyStatus === "copied"
                  ? "已复制"
                  : copyStatus === "error"
                    ? "复制失败"
                    : "复制内容"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
