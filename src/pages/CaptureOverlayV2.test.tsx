import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureOverlayV2 } from "./CaptureOverlayV2";

const captureApi = vi.hoisted(() => ({
  claimUnifiedCaptureOverlay: vi.fn(),
  closeUnifiedCaptureOverlay: vi.fn(),
  completeUnifiedAnnotatedCapture: vi.fn(),
  completeUnifiedCaptureSelection: vi.fn(),
  getUnifiedCaptureOverlay: vi.fn(),
  getUnifiedWindowCandidates: vi.fn(),
  markUnifiedCaptureOverlayPainted: vi.fn(),
  startUnifiedLongCapture: vi.fn(),
  writeDiagnosticLog: vi.fn(),
}));
const eventApi = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: () => "asset://localhost/frozen.png",
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (
      event: string,
      handler: (event: { payload: unknown }) => void,
    ) => {
      eventApi.listeners.set(event, handler);
      return () => eventApi.listeners.delete(event);
    },
  ),
}));
vi.mock("../lib/tauri", () => captureApi);

describe("统一截图覆盖层", () => {
  beforeEach(() => {
    Object.defineProperty(window, "PointerEvent", {
      configurable: true,
      value: MouseEvent,
    });
    captureApi.claimUnifiedCaptureOverlay.mockReset();
    captureApi.claimUnifiedCaptureOverlay.mockResolvedValue(true);
    captureApi.closeUnifiedCaptureOverlay.mockReset();
    captureApi.closeUnifiedCaptureOverlay.mockResolvedValue(undefined);
    captureApi.completeUnifiedAnnotatedCapture.mockReset();
    captureApi.completeUnifiedAnnotatedCapture.mockResolvedValue({
      id: "capture-1",
      path: "/tmp/capture.png",
      mode: "region",
      capturedAt: "2026-12-06T00:00:00Z",
      width: 720,
      height: 450,
      copiedToClipboard: true,
      previewDataUrl: "",
    });
    captureApi.completeUnifiedCaptureSelection.mockReset();
    captureApi.completeUnifiedCaptureSelection.mockResolvedValue({
      id: "capture-ocr",
      path: "/tmp/capture-ocr.png",
      mode: "region",
      capturedAt: "2026-12-06T00:00:00Z",
      width: 720,
      height: 450,
      copiedToClipboard: true,
      previewDataUrl: "",
    });
    captureApi.getUnifiedCaptureOverlay.mockReset();
    captureApi.getUnifiedWindowCandidates.mockReset();
    captureApi.getUnifiedWindowCandidates.mockResolvedValue([]);
    captureApi.markUnifiedCaptureOverlayPainted.mockReset();
    captureApi.markUnifiedCaptureOverlayPainted.mockResolvedValue(undefined);
    captureApi.startUnifiedLongCapture.mockReset();
    captureApi.startUnifiedLongCapture.mockResolvedValue(undefined);
    captureApi.writeDiagnosticLog.mockReset();
    eventApi.listeners.clear();
    captureApi.getUnifiedCaptureOverlay.mockResolvedValue({
      id: "freeze-1",
      displayId: 1,
      imagePath: "/tmp/frozen.png",
      previewPath: "/tmp/frozen-preview.png",
      frameReady: true,
      logicalWidth: 1440,
      logicalHeight: 900,
      scale: 2,
    });
    const context = {
      arc: vi.fn(),
      beginPath: vi.fn(),
      clearRect: vi.fn(),
      createPattern: vi.fn(() => ({})),
      drawImage: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      lineTo: vi.fn(),
      moveTo: vi.fn(),
      restore: vi.fn(),
      save: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: vi.fn(() => context),
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      value: (callback: BlobCallback) => {
        callback({
          arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer),
          type: "image/png",
        } as Blob);
      },
    });
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    vi.stubGlobal(
      "Image",
      class MockImage {
        crossOrigin = "";
        decoding = "";
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        private source = "";

        get src() {
          return this.source;
        }

        set src(value: string) {
          this.source = value;
          queueMicrotask(() => this.onload?.());
        }

        decode() {
          return Promise.resolve();
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("显示灰色遮罩并在冻结画面加载后进入可交互状态", async () => {
    const { container } = render(<CaptureOverlayV2 displayId={1} />);

    await waitFor(() => {
      expect(container.querySelector("img.is-final")).not.toBeNull();
    });
    expect(container.querySelector(".capture-overlay-v2-dim")).not.toBeNull();
    expect(captureApi.getUnifiedCaptureOverlay).toHaveBeenCalledWith(1);

    fireEvent.load(container.querySelector("img.is-final")!);

    expect(container.querySelector(".capture-overlay-v2")).toHaveClass(
      "is-ready",
    );
    expect(container.querySelector(".capture-overlay-v2-dim")).not.toBeNull();
  });

  it("收到冻结画面完成事件后再加载图片", async () => {
    captureApi.getUnifiedCaptureOverlay.mockResolvedValueOnce({
      id: "freeze-1",
      displayId: 1,
      imagePath: "/tmp/frozen.png",
      previewPath: "/tmp/frozen-preview.png",
      frameReady: false,
      logicalWidth: 1440,
      logicalHeight: 900,
      scale: 2,
    });
    const { container } = render(<CaptureOverlayV2 displayId={1} />);

    await waitFor(() => {
      expect(container.querySelector(".capture-overlay-v2-dim")).not.toBeNull();
      expect(eventApi.listeners.has("capture-overlay-v2-frame-ready")).toBe(
        true,
      );
    });
    expect(container.querySelector("img.is-final")).toBeNull();
    await waitFor(() => {
      expect(captureApi.markUnifiedCaptureOverlayPainted).toHaveBeenCalledWith(
        "freeze-1",
        1,
      );
    });

    act(() => {
      eventApi.listeners.get("capture-overlay-v2-frame-ready")?.({
        payload: { id: "freeze-1", displayId: 1 },
      });
    });

    await waitFor(() => {
      expect(container.querySelector("img.is-final")).not.toBeNull();
    });
  });

  it("在覆盖层内编辑并导出标注后的截图", async () => {
    const { container } = render(<CaptureOverlayV2 displayId={1} />);
    await waitFor(() =>
      expect(container.querySelector("img.is-final")).not.toBeNull(),
    );
    fireEvent.load(container.querySelector("img.is-final")!);

    const root = container.querySelector(".capture-overlay-v2")!;
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1440,
      bottom: 900,
      width: 1440,
      height: 900,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(root, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.pointerMove(root, {
      pointerId: 1,
      clientX: 820,
      clientY: 550,
    });
    fireEvent.pointerUp(root, {
      pointerId: 1,
      clientX: 820,
      clientY: 550,
    });

    const edit = await screen.findByRole("button", { name: "编辑截图" });
    expect(edit).toHaveAttribute("data-tooltip", "编辑截图");
    fireEvent.click(edit);
    await waitFor(() =>
      expect(
        container.querySelector(".capture-overlay-v2-editor-canvas canvas"),
      ).not.toBeNull(),
    );
    await waitFor(() =>
      expect(
        container.querySelector(".capture-overlay-v2-editor-canvas"),
      ).toHaveClass("is-ready"),
    );
    expect(screen.getByRole("button", { name: "选择标注" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "删除选中标注" }),
    ).toBeDisabled();
    const lineWidth = screen.getByRole("slider", { name: "粗细" });
    expect(lineWidth).toHaveStyle({ "--range-progress": "20.0%" });
    fireEvent.change(lineWidth, { target: { value: "12" } });
    expect(lineWidth).toHaveStyle({ "--range-progress": "100.0%" });
    expect(screen.getByRole("button", { name: "撤销" })).toHaveAttribute(
      "data-tooltip",
      "撤销",
    );
    expect(
      container.querySelector(".capture-overlay-v2-toolbar"),
    ).toHaveAttribute("data-tooltip-placement", "top");

    const copy = screen.getByRole("button", { name: "复制截图" });
    await waitFor(() => expect(copy).toBeEnabled());
    fireEvent.click(copy);

    await waitFor(() =>
      expect(captureApi.completeUnifiedAnnotatedCapture).toHaveBeenCalledWith(
        "freeze-1",
        1,
        "copy",
        expect.any(Uint8Array),
      ),
    );
    expect(captureApi.completeUnifiedCaptureSelection).not.toHaveBeenCalled();
  });

  it("全屏模式直接使用整个显示器作为选区", async () => {
    const { container } = render(
      <CaptureOverlayV2 displayId={1} intent="fullscreen" />,
    );
    await waitFor(() =>
      expect(container.querySelector("img.is-final")).not.toBeNull(),
    );
    fireEvent.load(container.querySelector("img.is-final")!);

    await waitFor(() =>
      expect(captureApi.claimUnifiedCaptureOverlay).toHaveBeenCalledWith(
        "freeze-1",
        1,
      ),
    );
    expect(
      container.querySelector(".capture-overlay-v2-selection"),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "复制截图" })).toBeInTheDocument();
  });

  it("区域截图选区完成后可以再次点击长截图", async () => {
    const { container } = render(<CaptureOverlayV2 displayId={1} />);
    await waitFor(() =>
      expect(container.querySelector("img.is-final")).not.toBeNull(),
    );
    fireEvent.load(container.querySelector("img.is-final")!);
    const root = container.querySelector(".capture-overlay-v2")!;
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1440,
      bottom: 900,
      width: 1440,
      height: 900,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(root, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.pointerMove(root, {
      pointerId: 1,
      clientX: 800,
      clientY: 600,
    });
    fireEvent.pointerUp(root, {
      pointerId: 1,
      clientX: 800,
      clientY: 600,
    });

    fireEvent.click(screen.getByRole("button", { name: "长截图" }));

    await waitFor(() =>
      expect(captureApi.startUnifiedLongCapture).toHaveBeenCalledWith(
        "freeze-1",
        1,
        expect.objectContaining({ x: 100, y: 100, width: 700, height: 500 }),
      ),
    );
  });

  it("截图 OCR 模式在选区完成后自动执行 OCR", async () => {
    const { container } = render(
      <CaptureOverlayV2 displayId={1} intent="ocr" />,
    );
    await waitFor(() =>
      expect(container.querySelector("img.is-final")).not.toBeNull(),
    );
    fireEvent.load(container.querySelector("img.is-final")!);
    const root = container.querySelector(".capture-overlay-v2")!;
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1440,
      bottom: 900,
      width: 1440,
      height: 900,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(root, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.pointerMove(root, {
      pointerId: 1,
      clientX: 600,
      clientY: 500,
    });
    fireEvent.pointerUp(root, {
      pointerId: 1,
      clientX: 600,
      clientY: 500,
    });

    await waitFor(() =>
      expect(captureApi.completeUnifiedCaptureSelection).toHaveBeenCalledWith(
        "freeze-1",
        1,
        expect.objectContaining({ x: 100, y: 100, width: 500, height: 400 }),
        "ocr",
      ),
    );
  });
});
