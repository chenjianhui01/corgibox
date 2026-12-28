import { errorText, t, locale } from "../lib/i18n";
import { TextPreview } from "./TextPreview";
import { ImagePreview } from "./ImagePreview";
import { PreviewNavigation, FailureNotice } from "./Controls";
import { Clipboard, Image as ImageIcon, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { copyClipboardSelection } from "../lib/tauri";
import type { ActivityRecord, ClipboardPreview } from "../types";

interface ClipboardPreviewDialogProps {
  item: ActivityRecord;
  preview: ClipboardPreview | null;
  loading: boolean;
  error: string;
  onClose: () => void;
  onCopy: () => Promise<void>;
  index: number;
  total: number;
  onStep: (delta: number) => void;
  onRetry: () => void;
}

function formatPreviewTime(value: string) {
  return new Date(value).toLocaleString(locale(), {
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
  index,
  total,
  onStep,
  onRetry,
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

  const [failure, setFailure] = useState("");
  const handleCopy = async (selection?: string) => {
    if (copyStatus === "copying") return;
    setFailure("");
    setCopyStatus("copying");
    try {
      if (selection !== undefined) await copyClipboardSelection(selection);
      else await onCopy();
      setCopyStatus("copied");
    } catch (e) {
      setFailure(t("复制失败：") + errorText(e));
      setCopyStatus("error");
    }
  };
  useEffect(() => {
    if (copyStatus !== "copied") return;
    const t = setTimeout(() => setCopyStatus("idle"), 1300);
    return () => clearTimeout(t);
  }, [copyStatus]);
  const actions = {
    shortcut: false,
    onCopy: handleCopy,
    disabled: copyStatus === "copying",
    copyLabel:
      copyStatus === "copied"
        ? t("已复制")
        : copyStatus === "copying"
          ? t("正在复制…")
          : t("复制内容"),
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
        className="clipboard-preview-dialog quick-panel quick-viewer"
        onKeyDown={(e) => {
          if (
            e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLTextAreaElement ||
            e.target instanceof HTMLSelectElement ||
            e.altKey ||
            e.metaKey ||
            e.shiftKey
          )
            return;
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            onStep(e.key === "ArrowLeft" ? -1 : 1);
          }
        }}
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
                {preview?.sourceAppName ||
                  item.sourceAppName ||
                  t("来源应用未知")}
                <span>·</span>
                {formatPreviewTime(preview?.createdAt || item.createdAt)}
              </p>
            </div>
          </div>
          <PreviewNavigation index={index} total={total} onStep={onStep} />
          <button
            ref={closeButtonRef}
            className="clipboard-preview-close"
            type="button"
            aria-label={
              item.kind === "capture" ? t("关闭截图预览") : t("关闭剪贴板预览")
            }
            title={t("关闭")}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </header>

        {failure && (
          <div className="quick-copy-error" role="alert">
            {failure}
          </div>
        )}
        {loading ? (
          <div className="clipboard-preview-state" role="status">
            {t("正在读取…")}
          </div>
        ) : error ? (
          <FailureNotice message={t("无法预览：") + error} retry={onRetry} />
        ) : preview?.contentType === "text" ? (
          <TextPreview key={preview.id} preview={preview} {...actions} />
        ) : preview?.imagePath ? (
          <ImagePreview
            key={item.id}
            path={preview.imagePath}
            gif={
              item.gif
                ? {
                    ...item.gif,
                    id: item.id,
                    width: item.width!,
                    height: item.height!,
                  }
                : undefined
            }
            {...actions}
          />
        ) : (
          <FailureNotice message={t("暂无可预览内容")} retry={onRetry} />
        )}
      </section>
    </div>
  );
}
