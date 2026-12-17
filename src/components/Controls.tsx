import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";

export function Select({
  wrapperClass = "settings-select",
  ...props
}: ComponentPropsWithoutRef<"select"> & { wrapperClass?: string }) {
  return (
    <span className={wrapperClass}>
      <select {...props} />
      <ChevronDown size={14} aria-hidden="true" />
    </span>
  );
}

export function PreviewNavigation({
  index,
  total,
  onStep,
}: {
  index: number;
  total: number;
  onStep: (delta: number) => void;
}) {
  return (
    <nav aria-label="切换预览">
      <button
        aria-label="上一条"
        title="上一条 · ←"
        disabled={index <= 0}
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
        disabled={index + 1 >= total}
        onClick={() => onStep(1)}
      >
        <ChevronRight size={17} />
      </button>
    </nav>
  );
}

export function FailureNotice({
  message,
  retry,
}: {
  message: string;
  retry?: () => void;
}) {
  return (
    <div className="failure-notice" role="alert">
      <span>{message}</span>
      {retry && (
        <button className="icon-text-button" onClick={retry}>
          重试
        </button>
      )}
    </div>
  );
}
