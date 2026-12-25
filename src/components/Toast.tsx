import { t } from "../lib/i18n";
import { X } from "lucide-react";
import type { ReactNode } from "react";

export type ToastTone = "info" | "success" | "error";

interface ToastProps {
  message: string;
  tone?: ToastTone;
  action?: ReactNode;
  onClose: () => void;
}

const titles: Record<ToastTone, string> = {
  info: "提示",
  success: "操作完成",
  error: "操作未完成",
};

export function Toast({ message, tone = "info", action, onClose }: ToastProps) {
  return (
    <aside className={`app-toast ${tone}`} role="status" aria-live="polite">
      <div className="app-toast-copy">
        <strong>{t(titles[tone])}</strong>
        <span>{message}</span>
        {action}
      </div>
      <button
        className="app-toast-close"
        aria-label={t("关闭提示")}
        title={t("关闭提示")}
        onClick={onClose}
      >
        <X size={14} />
      </button>
    </aside>
  );
}
