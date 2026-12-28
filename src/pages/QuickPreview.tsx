import { errorText, t } from "../lib/i18n";
import { ArrowLeft, FileText, Image as ImageIcon, X } from "lucide-react";
import { useEffect, useState } from "react";
import { getClipboardPreview } from "../lib/tauri";
import type { ActivityRecord, ClipboardPreview } from "../types";
import { PreviewNavigation, FailureNotice } from "../components/Controls";
import { ImagePreview } from "../components/ImagePreview";
import { TextPreview } from "../components/TextPreview";

interface QuickPreviewProps {
  query?: string;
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
  query,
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
  const [attempt, retry] = useState(0);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    if (item.mode === "gif") {
      setPreview({
        id: item.id,
        contentType: "image",
        text: null,
        imagePath: item.path,
        width: item.width,
        height: item.height,
        createdAt: item.createdAt,
        sourceAppName: item.sourceAppName,
      });
      return;
    }
    let stale = false;
    void (
      query
        ? getClipboardPreview(item.id, 0, query)
        : getClipboardPreview(item.id)
    )
      .then((result) => {
        if (!stale) setPreview(result);
      })
      .catch((reason) => {
        if (!stale) setFailure(errorText(reason));
      });
    return () => {
      stale = true;
    };
  }, [item.id, attempt, query]);

  const image = preview ? preview.contentType === "image" : item.text == null;
  const Icon = image ? ImageIcon : FileText;
  return (
    <>
      <header>
        <button onClick={onBack}>
          <ArrowLeft size={16} />
          {t("返回列表")}
        </button>
        <span className="quick-heading">
          <Icon size={16} />
          {item.gif ? t("GIF 预览") : image ? t("图片预览") : t("文本预览")}
        </span>
        <span className="quick-source">{item.sourceAppName}</span>
        <PreviewNavigation index={index} total={total} onStep={onStep} />
        <button aria-label={t("关闭快速面板")} onClick={() => void onClose()}>
          <X size={17} />
        </button>
      </header>
      {error && (
        <div className="quick-copy-error" role="alert">
          {error}
        </div>
      )}
      {failure ? (
        <FailureNotice
          message={failure}
          retry={() => {
            setFailure("");
            retry((v) => v + 1);
          }}
        />
      ) : !preview ? (
        <p className="quick-message" role="status">
          {t("正在读取…")}
        </p>
      ) : preview.imagePath ? (
        <ImagePreview
          panel
          key={item.id}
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
          path={preview.imagePath}
          onCopy={() => void onCopy()}
        />
      ) : (
        <TextPreview preview={preview} onCopy={onCopy} />
      )}
    </>
  );
}
