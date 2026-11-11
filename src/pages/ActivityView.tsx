import {
  Clipboard,
  Crop,
  Search,
  Sparkles,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  captureScreenshot,
  isTauri,
  loadLatestCapture,
  showWindow,
} from "../lib/tauri";
import type { CaptureMode, CaptureRecord } from "../types";

interface ActivityViewProps {
  title?: string;
}

const captureModeLabels: Record<CaptureMode, string> = {
  region: "区域截图",
  window: "窗口截图",
  fullscreen: "全屏截图",
  repeat: "重复上次区域",
};

export function ActivityView({ title = "全部活动" }: ActivityViewProps) {
  const [latestCapture, setLatestCapture] = useState<CaptureRecord | null>(null);
  const [busyMode, setBusyMode] = useState<CaptureMode | null>(null);
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let unlisten: (() => void) | undefined;
    void loadLatestCapture().then((capture) => {
      if (capture) {
        setLatestCapture(capture);
      }
    });
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      unlisten = await listen<CaptureRecord>("capture-completed", (event) => {
        setLatestCapture(event.payload);
        setStatus(
          event.payload.copiedToClipboard === true
            ? "截图已保存并复制到剪贴板"
            : event.payload.copiedToClipboard === false
              ? "截图已保存，但复制到剪贴板失败"
              : "截图已保存",
        );
      });
    });

    return () => unlisten?.();
  }, []);

  const runCapture = async (mode: CaptureMode) => {
    setBusyMode(mode);
    setStatus("正在截图，请拖动选择区域…");
    try {
      const capture = await captureScreenshot(mode);
      setLatestCapture(capture);
      setStatus(
        capture.copiedToClipboard === true
          ? "截图已保存并复制到剪贴板"
          : capture.copiedToClipboard === false
            ? "截图已保存，但复制到剪贴板失败"
            : "截图已保存",
      );
    } catch (error) {
      setStatus(`截图失败：${String(error)}`);
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <div className="page">
      <header className="page-header">
        <div className="title-group">
          <p className="eyebrow">ACTIVITY</p>
          <h1>{title}</h1>
          <p>截图、文字和剪贴板内容会汇合在这里。</p>
        </div>
        <div className="header-actions">
          <button className="secondary-button" onClick={() => showWindow("quick")}>
            <Sparkles size={16} />
            打开快速面板
          </button>
          <button
            className="primary-button"
            disabled={busyMode !== null}
            onClick={() => void runCapture("region")}
          >
            <Crop size={16} />
            {busyMode ? "正在截图…" : "区域截图"}
          </button>
        </div>
      </header>

      <div className="filter-bar">
        <label className="search-field">
          <Search size={16} />
          <span className="sr-only">搜索活动</span>
          <input type="search" placeholder="搜索截图、文字或剪贴板内容" />
        </label>
        <button className="filter-chip active">全部</button>
        <button className="filter-chip">截图</button>
        <button className="filter-chip">剪贴板</button>
        <button className="filter-chip">收藏</button>
      </div>

      {status && (
        <div className="inline-status" role="status" aria-live="polite">
          {status}
        </div>
      )}

      {latestCapture ? (
        <section className="capture-preview" aria-label="最近截图">
          <div className="capture-image-frame">
            <img src={latestCapture.previewDataUrl} alt="最近一次截图预览" />
          </div>
          <div className="capture-meta">
            <p className="eyebrow">LATEST CAPTURE</p>
            <h2>截图已就绪</h2>
            <dl>
              <div>
                <dt>尺寸</dt>
                <dd>
                  {latestCapture.width} × {latestCapture.height}
                </dd>
              </div>
              <div>
                <dt>方式</dt>
                <dd>
                  {captureModeLabels[latestCapture.mode] ?? latestCapture.mode}
                </dd>
              </div>
              <div>
                <dt>剪贴板</dt>
                <dd>
                  {latestCapture.copiedToClipboard === true
                    ? "已复制"
                    : latestCapture.copiedToClipboard === false
                      ? "复制失败"
                      : "未记录"}
                </dd>
              </div>
            </dl>
            <button
              className="secondary-button"
              onClick={() => void runCapture("region")}
            >
              <Crop size={16} />
              再次截图
            </button>
          </div>
        </section>
      ) : (
        <section className="empty-state" aria-label="空活动列表">
        <div className="empty-illustration">
          <Crop size={28} />
          <Clipboard size={16} />
        </div>
        <h2>还没有活动记录</h2>
        <p>从一次截图开始。之后的 OCR、翻译和剪贴板内容都会按时间归档。</p>
        <div className="empty-actions">
          <button
            className="primary-button"
            disabled={busyMode !== null}
            onClick={() => void runCapture("region")}
          >
            <Crop size={16} />
            {busyMode ? "正在截图…" : "开始截图"}
          </button>
          <button className="text-button">查看快捷键</button>
        </div>
        </section>
      )}

      <section className="feature-strip" aria-label="能力概览">
        <div>
          <strong>本地 OCR</strong>
          <span>Apple Vision 离线识别</span>
        </div>
        <div>
          <strong>原文对照</strong>
          <span>系统翻译本地兜底</span>
        </div>
        <div>
          <strong>模型处理</strong>
          <span>DeepSeek 与兼容接口</span>
        </div>
      </section>
    </div>
  );
}
