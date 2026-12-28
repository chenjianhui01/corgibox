import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureOverlayV2 } from "./CaptureOverlayV2";

const captureApi = vi.hoisted(() => ({
  claimUnifiedCaptureOverlay: vi.fn(),
  releaseUnifiedCaptureOverlay: vi.fn(),
  overlayPointer: vi.fn(),
  sampleOverlayPixels: vi.fn(),
  copyOverlayColor: vi.fn(),
  closeUnifiedCaptureOverlay: vi.fn(),
  completeUnifiedAnnotatedCapture: vi.fn(),
  completeUnifiedCaptureSelection: vi.fn(),
  getUnifiedCaptureOverlay: vi.fn(),
  getUnifiedWindowCandidates: vi.fn(),
  markUnifiedCaptureOverlayPainted: vi.fn(),
  prepareOverlayImage: vi.fn(),
  startUnifiedLongCapture: vi.fn(),
  startUnifiedGifCapture: vi.fn(),
  getAppSettings:vi.fn(async()=>({gif:{fps:8,cursor:true}})),
  writeDiagnosticLog: vi.fn(),
}));
const eventApi = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: () => "asset://localhost/frozen.png",
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(),
  listen: vi.fn(
    async (event: string, handler: (event: { payload: unknown }) => void) => {
      eventApi.listeners.set(event, handler);
      return () => eventApi.listeners.delete(event);
    },
  ),
}));
vi.mock("../lib/tauri", () => captureApi);

describe("统一截图覆盖层", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(window, "PointerEvent", {
      configurable: true,
      value: MouseEvent,
    });
    captureApi.overlayPointer.mockReset().mockResolvedValue(null);
    captureApi.sampleOverlayPixels.mockReset();
    captureApi.copyOverlayColor.mockReset().mockResolvedValue(undefined);
    captureApi.releaseUnifiedCaptureOverlay
      .mockReset()
      .mockResolvedValue(undefined);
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
    captureApi.startUnifiedLongCapture.mockClear();
    captureApi.startUnifiedGifCapture.mockClear();
    captureApi.prepareOverlayImage.mockReset();
    captureApi.prepareOverlayImage.mockResolvedValue({
      path: "/tmp/crop.png",
      width: 400,
      height: 200,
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
      fillRect: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      lineTo: vi.fn(),
      moveTo: vi.fn(),
      restore: vi.fn(),
      save: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
      putImageData: vi.fn(),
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
      "ImageData",
      class {
        constructor(public data: Uint8ClampedArray) {}
      },
    );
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
    // 轮询同样保持未就绪，只有下方事件可以解锁原图。
    captureApi.getUnifiedCaptureOverlay.mockResolvedValue({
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

  const memorySession = {
    id: "resident-1",
    displayId: 1,
    frameReady: true,
    memoryBacked: true,
    imagePath: "/tmp/unused.png",
    previewPath: "/tmp/preview.jpg",
    logicalWidth: 1440,
    logicalHeight: 900,
    scale: 2,
    intent: "region",
  };

  async function selectMemoryFrame() {
    captureApi.getUnifiedCaptureOverlay.mockResolvedValue(memorySession);
    render(<CaptureOverlayV2 displayId={1} />);
    const root = await screen.findByRole("main");
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1440, 900),
    );
    expect(root.querySelector(".is-final")).toBeNull();
    fireEvent.load(root.querySelector(".is-preview")!);
    fireEvent.pointerDown(root, { clientX: 10, clientY: 20 });
    fireEvent.pointerUp(root, { clientX: 210, clientY: 120 });
    await screen.findByRole("button", { name: "复制截图" });
    return root;
  }

  it("内存帧直接复制，不依赖全屏 PNG 或编辑画布", async () => {
    await selectMemoryFrame();
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() =>
      expect(captureApi.closeUnifiedCaptureOverlay).toHaveBeenCalledWith(
        "resident-1",
      ),
    );
    expect(captureApi.completeUnifiedCaptureSelection).toHaveBeenCalledWith(
      "resident-1",
      1,
      { x: 10, y: 20, width: 200, height: 100 },
      "copy",
    );
    expect(captureApi.prepareOverlayImage).not.toHaveBeenCalled();
  });

  it("内存帧只为编辑请求无损选区，重用页面时丢弃旧画布及迟到事件", async () => {
    await selectMemoryFrame();
    fireEvent.click(screen.getByRole("button", { name: "编辑截图" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "复制截图" })).toBeEnabled(),
    );
    expect(captureApi.prepareOverlayImage).toHaveBeenCalledWith(
      "resident-1",
      1,
      { x: 10, y: 20, width: 200, height: 100 },
    );
    act(() =>
      eventApi.listeners.get("capture-overlay-v2-session")?.({
        payload: { ...memorySession, id: "resident-2", intent: "region" },
      }),
    );
    const root = screen.getByRole("main");
    expect(root.querySelector("canvas")).toBeNull();
    expect(root.querySelector(".capture-overlay-v2-selection")).toBeNull();
    expect(root).not.toHaveClass("is-ready");
    act(() => {
      eventApi.listeners.get("capture-overlay-v2-ended")?.({
        payload: "resident-1",
      });
      eventApi.listeners.get("capture-overlay-v2-selected")?.({
        payload: { id: "resident-1", displayId: 2 },
      });
    });
    expect(root).not.toHaveClass("is-locked");
    fireEvent.load(root.querySelector(".is-preview")!);
    await waitFor(() =>
      expect(captureApi.getUnifiedWindowCandidates).toHaveBeenCalledWith(
        "resident-2",
        1,
      ),
    );
    act(() =>
      eventApi.listeners.get("capture-overlay-v2-ended")?.({
        payload: "resident-2",
      }),
    );
    expect(screen.queryByRole("main")).toBeNull();
  });

  it("内存预览加载失败时使用同帧原图", async () => {
    captureApi.getUnifiedCaptureOverlay.mockResolvedValue(memorySession);
    render(<CaptureOverlayV2 displayId={1} />);
    const root = await screen.findByRole("main");
    fireEvent.error(root.querySelector(".is-preview")!);
    await waitFor(() => expect(root.querySelector(".is-final")).not.toBeNull());
    expect(captureApi.prepareOverlayImage).toHaveBeenCalledWith(
      "resident-1",
      1,
      { x: 0, y: 0, width: 1440, height: 900 },
    );
    fireEvent.load(root.querySelector(".is-final")!);
    expect(root).toHaveClass("is-ready");
  });

  async function selectOnPreview() {
    captureApi.getUnifiedCaptureOverlay.mockResolvedValue({
      id: "freeze-1",
      displayId: 1,
      imagePath: "/tmp/frozen.png",
      previewPath: "/tmp/preview.jpg",
      frameReady: false,
      logicalWidth: 1440,
      logicalHeight: 900,
      scale: 2,
    });
    const { container } = render(<CaptureOverlayV2 displayId={1} />);
    const root = await screen.findByRole("main");
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1440, 900),
    );
    await waitFor(() =>
      expect(root.querySelector(".is-preview")).not.toBeNull(),
    );
    const preview = root.querySelector(".is-preview")!;
    fireEvent.error(preview);
    expect(root).not.toHaveClass("is-ready");
    fireEvent.load(preview);
    expect(root).toHaveClass("is-ready");
    fireEvent.pointerDown(root, { clientX: 50, clientY: 100 });
    // 快速松开鼠标，屏幕选择权的异步应答尚未返回。
    fireEvent.pointerUp(root, { clientX: 250, clientY: 200 });
    await screen.findByRole("button", { name: "复制截图" });
    return root;
  }

  function loadOriginal(root: HTMLElement) {
    act(() =>
      eventApi.listeners.get("capture-overlay-v2-frame-ready")?.({
        payload: { id: "freeze-1", displayId: 1 },
      }),
    );
    fireEvent.load(root.querySelector(".is-final")!);
  }

  async function openMarkup() {
    const root = await selectOnPreview();
    loadOriginal(root);
    fireEvent.click(screen.getByRole("button", { name: "编辑截图" }));
    await waitFor(() =>
      expect(
        root.querySelector(".capture-overlay-v2-editor-canvas"),
      ).toHaveClass("is-ready"),
    );
    const canvas = root.querySelector("canvas")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(
      new DOMRect(50, 100, 200, 100),
    );
    return { root, canvas };
  }

  it("右键逐级退回，释放选区后可重新框选，空白时退出", async () => {
    const { root, canvas } = await openMarkup();
    expect(fireEvent.contextMenu(canvas)).toBe(false);
    expect(screen.getByRole("button", { name: "编辑截图" })).toBeEnabled();
    expect(captureApi.releaseUnifiedCaptureOverlay).not.toHaveBeenCalled();
    fireEvent.contextMenu(root);
    await waitFor(() =>
      expect(root.querySelector(".capture-overlay-v2-selection")).toBeNull(),
    );
    expect(captureApi.releaseUnifiedCaptureOverlay).toHaveBeenCalledWith(
      "freeze-1",
      1,
    );
    expect(captureApi.closeUnifiedCaptureOverlay).not.toHaveBeenCalled();
    fireEvent.pointerDown(root, { clientX: 130, clientY: 220 });
    fireEvent.pointerUp(root, { clientX: 410, clientY: 420 });
    await screen.findByRole("button", { name: "编辑截图" });
    expect(captureApi.claimUnifiedCaptureOverlay).toHaveBeenCalledTimes(2);
    fireEvent.contextMenu(root);
    await waitFor(() =>
      expect(root.querySelector(".capture-overlay-v2-selection")).toBeNull(),
    );
    fireEvent.contextMenu(root);
    expect(captureApi.closeUnifiedCaptureOverlay).toHaveBeenCalledOnce();
  });

  it("双击标注不复制，双击空白复制当前遮挡结果", async () => {
    const { canvas } = await openMarkup();
    fireEvent.click(screen.getByRole("button", { name: "实色遮挡" }));
    fireEvent.pointerDown(canvas, { button: 0, clientX: 75, clientY: 125 });
    fireEvent.pointerMove(canvas, { clientX: 125, clientY: 150 });
    fireEvent.pointerUp(canvas, { clientX: 125, clientY: 150 });
    fireEvent.doubleClick(canvas, { clientX: 95, clientY: 130 });
    expect(captureApi.completeUnifiedAnnotatedCapture).not.toHaveBeenCalled();
    fireEvent.doubleClick(canvas, { clientX: 180, clientY: 165 });
    await waitFor(() =>
      expect(captureApi.completeUnifiedAnnotatedCapture).toHaveBeenCalledOnce(),
    );
    expect(captureApi.completeUnifiedCaptureSelection).not.toHaveBeenCalled();
    expect(captureApi.closeUnifiedCaptureOverlay).toHaveBeenCalledOnce();
  });

  it("右键取消等待原图的复制，不会在原图就绪后误复制", async () => {
    const root = await selectOnPreview();
    fireEvent.doubleClick(root.querySelector(".capture-overlay-v2-selection")!);
    fireEvent.contextMenu(root);
    await waitFor(() =>
      expect(root.querySelector(".capture-overlay-v2-selection")).toBeNull(),
    );
    loadOriginal(root);
    expect(captureApi.completeUnifiedCaptureSelection).not.toHaveBeenCalled();
  });

  it.each(["Enter", "⌘C", "双击"])(
    "%s 在预览阶段只排队一次，原图就绪后复制",
    async (key) => {
      const root = await selectOnPreview();
      if (key === "双击") {
        fireEvent.doubleClick(
          root.querySelector(".capture-overlay-v2-selection")!,
        );
      } else {
        fireEvent.keyDown(
          window,
          key === "Enter" ? { key } : { key: "c", metaKey: true },
        );
      }
      expect(screen.getByRole("button", { name: "复制截图" })).toBeDisabled();
      fireEvent.keyDown(window, { key: "Enter" });
      expect(captureApi.completeUnifiedCaptureSelection).not.toHaveBeenCalled();
      loadOriginal(root);
      await waitFor(() =>
        expect(captureApi.closeUnifiedCaptureOverlay).toHaveBeenCalledOnce(),
      );
      expect(captureApi.completeUnifiedCaptureSelection).toHaveBeenCalledOnce();
      expect(captureApi.completeUnifiedCaptureSelection).toHaveBeenCalledWith(
        "freeze-1",
        1,
        { x: 50, y: 100, width: 200, height: 100 },
        "copy",
      );
    },
  );

  it("Esc 取消预览阶段的待执行动作，迟到的原图不会触发复制", async () => {
    const root = await selectOnPreview();
    fireEvent.click(screen.getByRole("button", { name: "复制截图" }));
    fireEvent.keyDown(window, { key: "Escape" });
    loadOriginal(root);
    expect(captureApi.closeUnifiedCaptureOverlay).toHaveBeenCalledOnce();
    expect(captureApi.completeUnifiedCaptureSelection).not.toHaveBeenCalled();
  });

  it("拖动选区和控制点、Retina 像素级微调后复制最新选区", async () => {
    const root = await selectOnPreview();
    const rect = root.querySelector(".capture-overlay-v2-selection")!;
    expect(rect.querySelectorAll("[data-handle]")).toHaveLength(8);
    fireEvent.pointerDown(rect, { clientX: 90, clientY: 140 });
    fireEvent.pointerMove(root, { clientX: 100, clientY: 150 });
    fireEvent.pointerUp(root, { clientX: 100, clientY: 150 });
    expect(rect).toHaveStyle({ left: "60px", top: "110px" });
    fireEvent.pointerDown(rect.querySelector('[data-handle="se"]')!, {
      clientX: 260,
      clientY: 210,
    });
    fireEvent.pointerUp(root, { clientX: 280, clientY: 250 });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowDown", shiftKey: true });
    loadOriginal(root);
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    await waitFor(() =>
      expect(captureApi.completeUnifiedCaptureSelection).toHaveBeenCalledWith(
        "freeze-1",
        1,
        { x: 59.5, y: 115, width: 220, height: 140 },
        "copy",
      ),
    );
    expect(captureApi.claimUnifiedCaptureOverlay).toHaveBeenCalledOnce();
  });

  it("编辑等待无损原图，文字输入和方向键不触发选区快捷操作", async () => {
    const root = await selectOnPreview();
    fireEvent.click(screen.getByRole("button", { name: "编辑截图" }));
    expect(root.querySelector("canvas")).toBeNull();
    loadOriginal(root);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "复制截图" })).toBeEnabled(),
    );
    const slider = screen.getByRole("slider", { name: "粗细" });
    fireEvent.keyDown(slider, { key: "c", metaKey: true });
    fireEvent.keyDown(slider, { key: "Enter" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(root.querySelector(".capture-overlay-v2-selection")).toHaveStyle({
      left: "50px",
    });
    expect(screen.getByRole("button", { name: "复制截图" })).toBeEnabled();
    expect(captureApi.completeUnifiedAnnotatedCapture).not.toHaveBeenCalled();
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
    expect(
      screen.getByRole("button", { name: "选择标注" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除选中标注" })).toBeDisabled();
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

    const canvas = container.querySelector(
      ".capture-overlay-v2-editor-canvas canvas",
    )!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 100, 720, 450),
    );
    fireEvent.click(screen.getByRole("button", { name: "实色遮挡" }));
    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 2,
      clientX: 140,
      clientY: 135,
    });
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 320, clientY: 220 });
    fireEvent.pointerUp(canvas, { pointerId: 2, clientX: 320, clientY: 220 });
    const long = screen.getByRole("button", { name: "长截图" });
    expect(long).toBeDisabled();
    expect(screen.getByRole("button", { name: "GIF 录制" })).toBeDisabled();
    fireEvent.click(long);
    expect(captureApi.startUnifiedLongCapture).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(long).toBeEnabled();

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
    expect(
      screen.getByRole("button", { name: "复制截图" }),
    ).toBeInTheDocument();
  });

  it.each([
    ["长截图", "startUnifiedLongCapture"],
    ["GIF 录制", "startUnifiedGifCapture"],
    ["Enter", "startUnifiedGifCapture"],
  ] as const)("区域截图选区完成后可以再次点击%s", async (label, method) => {
    const { container } = render(
      <CaptureOverlayV2
        displayId={1}
        intent={label === "Enter" ? "gif" : "region"}
      />,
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
      clientX: 800,
      clientY: 600,
    });
    fireEvent.pointerUp(root, {
      pointerId: 1,
      clientX: 800,
      clientY: 600,
    });

    if (label === "Enter") {
      await screen.findByRole("button", { name: /开始录制/ });
      expect(screen.queryByRole("button", { name: "编辑截图" })).toBeNull();
      fireEvent.keyDown(window, { key: "Enter" });
    } else fireEvent.click(await screen.findByRole("button", { name: label }));

    await waitFor(() =>
      expect(captureApi[method]).toHaveBeenCalledWith(
        "freeze-1",
        1,
        expect.objectContaining({ x: 100, y: 100, width: 700, height: 500 }),
        ...(label==="Enter"?[{fps:8,cursor:true}]:[]),
      ),
    );
  });

  it.each(["ocr", "silent-ocr"] as const)(
    "%s 模式在选区完成后直接提交对应动作",
    async (intent) => {
      const { container } = render(
        <CaptureOverlayV2 displayId={1} intent={intent} />,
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
          intent,
        ),
      );
    },
  );
  async function assistFrame() {
    captureApi.getUnifiedCaptureOverlay.mockResolvedValue(memorySession);
    captureApi.getUnifiedWindowCandidates.mockResolvedValue([
      {
        id: 7,
        ownerName: "测试窗口",
        title: "项目文档",
        x: 20,
        y: 30,
        width: 420,
        height: 210,
      },
    ]);
    const tile = new Uint8Array(17 * 13 * 4);
    tile.set([22, 119, 255, 255], 110 * 4);
    captureApi.sampleOverlayPixels.mockResolvedValue(
      btoa(String.fromCharCode(...tile)),
    );
    render(<CaptureOverlayV2 displayId={1} />);
    const root = await screen.findByRole("main");
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1440, 900),
    );
    fireEvent.load(root.querySelector(".is-preview")!);
    fireEvent.pointerMove(root, { clientX: 60, clientY: 80 });
    await screen.findByText("#1677FF");
    return root;
  }

  it("悬停只预选窗口，Option 暂停，单击吸附后可以微调", async () => {
    const root = await assistFrame();
    expect(root.querySelector(".capture-snap")).toHaveTextContent("项目文档");
    expect(root.querySelector(".capture-snap")).toHaveStyle({
      left: "20px",
      top: "30px",
    });
    fireEvent.keyDown(window, { key: "Alt" });
    expect(root.querySelector(".capture-snap")).toBeNull();
    fireEvent.pointerDown(root, { clientX: 60, clientY: 80, altKey: true });
    fireEvent.pointerUp(root, { clientX: 60, clientY: 80, altKey: true });
    expect(captureApi.claimUnifiedCaptureOverlay).not.toHaveBeenCalled();
    fireEvent.keyUp(window, { key: "Alt" });
    fireEvent.pointerDown(root, { clientX: 60, clientY: 80 });
    fireEvent.pointerUp(root, { clientX: 61, clientY: 82 });
    await screen.findByRole("button", { name: "复制截图" });
    expect(root.querySelector(".capture-assist")).toBeNull();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(root.querySelector(".capture-overlay-v2-selection")).toHaveStyle({
      left: "20.5px",
      top: "30px",
      width: "420px",
      height: "210px",
    });
  });

  it("窗口内拖动优先自由选区，松开后 C 不再取色", async () => {
    const root = await assistFrame();
    fireEvent.pointerDown(root, { clientX: 60, clientY: 80 });
    fireEvent.pointerMove(root, { clientX: 160, clientY: 160 });
    expect(root.querySelector(".capture-snap")).toBeNull();
    fireEvent.pointerUp(root, { clientX: 160, clientY: 160 });
    await screen.findByRole("button", { name: "复制截图" });
    fireEvent.keyDown(window, { key: "c" });
    expect(captureApi.copyOverlayColor).not.toHaveBeenCalled();
    expect(root.querySelector(".capture-overlay-v2-selection")).toHaveStyle({
      left: "60px",
      width: "100px",
      height: "80px",
    });
  });

  it("放大镜以原图像素显示坐标，C 重新读取当前位置的 sRGB 色值", async () => {
    await assistFrame();
    expect(screen.getByText("X 120")).toBeInTheDocument();
    expect(screen.getByText("Y 160")).toBeInTheDocument();
    expect(screen.getByText("RGB 22, 119, 255")).toBeInTheDocument();
    captureApi.overlayPointer.mockResolvedValue({
      displayId: 1,
      x: 90,
      y: 110,
    });
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    expect(captureApi.copyOverlayColor).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() =>
      expect(captureApi.copyOverlayColor).toHaveBeenCalledWith(
        "resident-1",
        "#1677FF",
      ),
    );
    expect(captureApi.sampleOverlayPixels).toHaveBeenLastCalledWith(
      "resident-1",
      1,
      { x: 180, y: 220, width: 17, height: 13 },
    );
    expect(captureApi.prepareOverlayImage).not.toHaveBeenCalled();
    expect(captureApi.completeUnifiedCaptureSelection).not.toHaveBeenCalled();
  });

  it("跨屏取色仅响应对应会话和显示器，取样失败不复制", async () => {
    await assistFrame();
    const pick = (id: string, displayId: number) =>
      eventApi.listeners.get("capture-overlay-v2-assist")?.({
        payload: { id, pick: { displayId, x: 30, y: 31 } },
      });
    pick("expired", 1);
    pick("resident-1", 2);
    expect(captureApi.sampleOverlayPixels).toHaveBeenCalledTimes(1);
    captureApi.sampleOverlayPixels.mockRejectedValueOnce(new Error("lost"));
    pick("resident-1", 1);
    await screen.findByText("取色失败，请重试");
    expect(captureApi.copyOverlayColor).not.toHaveBeenCalled();
  });

  it("浮层复用新工具并跨截图记忆颜色和粗细，遮挡隐藏样式控件", async () => {
    await selectMemoryFrame();
    fireEvent.click(screen.getByRole("button", { name: "编辑截图" }));
    const button = (name: string) => screen.getByRole("button", { name });
    for (const name of ["椭圆", "直线", "自动序号", "荧光笔", "实色遮挡"]) {
      fireEvent.click(button(name));
      expect(button(name)).toHaveAttribute("aria-pressed", "true");
    }
    expect(screen.queryByLabelText("颜色")).toBeNull();
    expect(screen.queryByLabelText("粗细")).toBeNull();
    fireEvent.click(button("直线"));
    fireEvent.change(screen.getByLabelText("颜色"), {
      target: { value: "#3174ab" },
    });
    fireEvent.change(screen.getByLabelText("粗细"), { target: { value: "8" } });
    act(() =>
      eventApi.listeners.get("capture-overlay-v2-session")?.({
        payload: { ...memorySession, id: "new-shot" },
      }),
    );
    const root = screen.getByRole("main");
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1440, 900),
    );
    fireEvent.load(root.querySelector(".is-preview")!);
    fireEvent.pointerDown(root, { clientX: 20, clientY: 40 });
    fireEvent.pointerUp(root, { clientX: 420, clientY: 260 });
    fireEvent.click(await screen.findByRole("button", { name: "编辑截图" }));
    expect(screen.getByLabelText("颜色")).toHaveValue("#3174ab");
    expect(screen.getByLabelText("粗细")).toHaveValue("8");
    await waitFor(() => expect(button("复制截图")).toBeEnabled());
  });
});
