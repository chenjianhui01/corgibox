import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureEditor } from "./CaptureEditor";

const windowApi = vi.hoisted(() => ({
  startDragging: vi.fn(),
  hide: vi.fn(),
}));
const editorApi = vi.hoisted(() => ({
  captureSaveFileName: vi.fn(),
  chooseCaptureSavePath: vi.fn(),
  copyCaptureFile: vi.fn(),
  getCaptureAnnotations: vi.fn(),
  getEditorSession: vi.fn(),
  getCaptureImage: vi.fn(),
  ocrRecognizeCapture: vi.fn(),
  pinCaptureSnapshotFromFile: vi.fn(),
  saveCaptureAnnotations: vi.fn(),
  saveCaptureCopyFromFile: vi.fn(),
  storeEditorSnapshot: vi.fn(),
  writeDiagnosticLog: vi.fn(),
}));
const eventApi = vi.hoisted(() => ({
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: windowApi.startDragging,
    hide: windowApi.hide,
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: eventApi.listen,
}));

vi.mock("../lib/tauri", () => ({
  captureSaveFileName: editorApi.captureSaveFileName,
  chooseCaptureSavePath: editorApi.chooseCaptureSavePath,
  copyCaptureFile: editorApi.copyCaptureFile,
  getCaptureAnnotations: editorApi.getCaptureAnnotations,
  getCaptureImage: editorApi.getCaptureImage,
  getEditorSession: editorApi.getEditorSession,
  ocrRecognizeCapture: editorApi.ocrRecognizeCapture,
  pinCaptureSnapshotFromFile: editorApi.pinCaptureSnapshotFromFile,
  saveCaptureAnnotations: editorApi.saveCaptureAnnotations,
  saveCaptureCopyFromFile: editorApi.saveCaptureCopyFromFile,
  storeEditorSnapshot: editorApi.storeEditorSnapshot,
  writeDiagnosticLog: editorApi.writeDiagnosticLog,
}));

let editorPrepareListener:
  | ((event: {
      payload: {
        id: string;
        path: string;
        width: number;
        height: number;
      };
    }) => void)
  | undefined;

describe("截图编辑器窗口拖动", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(window, "PointerEvent", {
      configurable: true,
      value: MouseEvent,
    });
    windowApi.startDragging.mockReset();
    windowApi.startDragging.mockResolvedValue(undefined);
    windowApi.hide.mockReset();
    windowApi.hide.mockResolvedValue(undefined);
    editorApi.getEditorSession.mockReset();
    editorApi.getEditorSession.mockResolvedValue(null);
    editorApi.chooseCaptureSavePath.mockReset();
    editorApi.captureSaveFileName.mockReset();
    editorApi.captureSaveFileName.mockReturnValue("20261116155640.png");
    editorApi.copyCaptureFile.mockReset();
    editorApi.copyCaptureFile.mockResolvedValue(undefined);
    editorApi.getCaptureAnnotations.mockReset();
    editorApi.getCaptureAnnotations.mockResolvedValue([]);
    editorApi.ocrRecognizeCapture.mockReset();
    editorApi.ocrRecognizeCapture.mockResolvedValue({
      text: "recognized",
    });
    editorApi.saveCaptureCopyFromFile.mockReset();
    editorApi.saveCaptureAnnotations.mockReset();
    editorApi.saveCaptureAnnotations.mockResolvedValue({
      version: 0,
      path: "/tmp/original.png",
    });
    editorApi.storeEditorSnapshot.mockReset();
    editorApi.storeEditorSnapshot.mockResolvedValue("/tmp/editor-snapshot.png");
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
    Object.defineProperty(HTMLCanvasElement.prototype, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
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
    eventApi.listen.mockReset();
    eventApi.listen.mockImplementation(
      async (
        _eventName: string,
        handler: (event: {
          payload: {
            id: string;
            path: string;
            width: number;
            height: number;
          };
        }) => void,
      ) => {
        editorPrepareListener = handler;
        return vi.fn();
      },
    );
    editorPrepareListener = undefined;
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
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  });

  async function renderLoadedEditor() {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      value: {},
    });
    editorApi.getEditorSession.mockResolvedValue({
      id: "capture-actions",
      path: "/tmp/capture-actions.png",
      width: 800,
      height: 600,
    });
    render(<CaptureEditor />);
    await screen.findByText("拖动画布可移动截图");
    await waitFor(() => expect(screen.queryByText("正在准备截图")).toBeNull());
  }

  it("点击非交互背景时可以移动窗口", async () => {
    render(<CaptureEditor />);

    fireEvent.pointerDown(screen.getByRole("main"), {
      button: 0,
    });

    await waitFor(() =>
      expect(windowApi.startDragging).toHaveBeenCalledTimes(1),
    );
  });

  it("长截图编辑器使用可滚动画布容器", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      value: {},
    });
    editorApi.getEditorSession.mockResolvedValue({
      id: "capture-tall",
      path: "/tmp/capture-tall.png",
      width: 1000,
      height: 5000,
    });
    const { container } = render(<CaptureEditor />);

    await screen.findByText("拖动画布可移动截图");
    expect(
      container.querySelector(
        ".editor-scroll-area .annotation-canvas-stage canvas",
      ),
    ).not.toBeNull();
  });

  it("重新打开历史截图时加载已有结构化标注", async () => {
    editorApi.getCaptureAnnotations.mockResolvedValue([
      {
        tool: "rect",
        color: "#e8833a",
        lineWidth: 4,
        points: [
          { x: 10, y: 10 },
          { x: 100, y: 80 },
        ],
      },
    ]);
    await renderLoadedEditor();

    expect(editorApi.getCaptureAnnotations).toHaveBeenCalledWith(
      "capture-actions",
    );
    expect(screen.getByRole("button", { name: "撤销" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重做" })).toBeDisabled();
  });

  it("选择马赛克后显示涂抹提示并隐藏颜色控件", () => {
    render(<CaptureEditor />);

    fireEvent.click(screen.getByRole("button", { name: "马赛克" }));

    expect(screen.getByText("拖动鼠标涂抹马赛克")).toBeInTheDocument();
    expect(screen.queryByLabelText("颜色")).not.toBeInTheDocument();
    expect(screen.getByLabelText("范围")).toBeInTheDocument();
  });

  it("文字工具提供独立字号调节", () => {
    render(<CaptureEditor />);

    fireEvent.click(screen.getByRole("button", { name: "文字" }));
    const fontSize = screen.getByLabelText("字号");

    expect(fontSize).toHaveValue("32");
    expect(
      (fontSize as HTMLElement).style.getPropertyValue("--range-progress"),
    ).toBe("23.8%");
    expect(screen.getByText("32px")).toBeInTheDocument();
    expect(screen.queryByLabelText("粗细")).not.toBeInTheDocument();

    fireEvent.change(fontSize, { target: { value: "48" } });
    expect(fontSize).toHaveValue("48");
    expect(
      (fontSize as HTMLElement).style.getPropertyValue("--range-progress"),
    ).toBe("42.9%");
    expect(screen.getByText("48px")).toBeInTheDocument();
  });

  it("粗细滑块两端显示细线和粗线图标", () => {
    render(<CaptureEditor />);

    fireEvent.click(screen.getByRole("button", { name: "矩形" }));
    expect(
      document.querySelector('[data-line-weight="thin"]'),
    ).toBeInTheDocument();
    expect(
      document.querySelector('[data-line-weight="thick"]'),
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole("slider", { name: "粗细" })
        .style.getPropertyValue("--range-progress"),
    ).toBe("20.0%");
  });

  it("新截图标注默认使用红色", () => {
    render(<CaptureEditor />);

    fireEvent.click(screen.getByRole("button", { name: "矩形" }));
    expect(screen.getByLabelText("颜色")).toHaveValue("#ff3b30");
  });

  it("标注支持撤销、重做并持久化结构化数据", async () => {
    await renderLoadedEditor();
    const canvas = document.querySelector(
      ".editor-stage canvas",
    ) as HTMLCanvasElement;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    });

    fireEvent.click(screen.getByRole("button", { name: "矩形" }));
    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 1,
      clientX: 20,
      clientY: 20,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      clientX: 120,
      clientY: 100,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1 });

    const undo = screen.getByRole("button", { name: "撤销" });
    const redo = screen.getByRole("button", { name: "重做" });
    await waitFor(() => expect(undo).toBeEnabled());
    await waitFor(() =>
      expect(editorApi.saveCaptureAnnotations).toHaveBeenCalledWith(
        "capture-actions",
        expect.arrayContaining([expect.objectContaining({ tool: "rect" })]),
      ),
    );

    expect(undo).toBeEnabled();
    expect(redo).toBeDisabled();

    fireEvent.click(undo);
    await waitFor(() => expect(redo).toBeEnabled());
    fireEvent.click(redo);
    await waitFor(() => expect(undo).toBeEnabled());
  });

  it("选择已有标注后可以点击删除", async () => {
    editorApi.getCaptureAnnotations.mockResolvedValue([
      {
        tool: "rect",
        color: "#e8833a",
        lineWidth: 4,
        points: [
          { x: 20, y: 20 },
          { x: 200, y: 160 },
        ],
      },
    ]);
    await renderLoadedEditor();
    const deleteButton = screen.getByRole("button", {
      name: "删除选中标注",
    });
    expect(deleteButton).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "选择标注" }));
    const canvas = document.querySelector(
      ".editor-stage canvas",
    ) as HTMLCanvasElement;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 80,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1 });

    await waitFor(() => expect(deleteButton).toBeEnabled());
    fireEvent.click(deleteButton);
    await waitFor(() => expect(deleteButton).toBeDisabled());
    expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled();
  });

  it("新截图载入时恢复移动截图工具", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      value: {},
    });
    render(<CaptureEditor />);

    fireEvent.click(screen.getByRole("button", { name: "马赛克" }));
    expect(screen.getByRole("button", { name: "马赛克" })).toHaveClass(
      "active",
    );

    await waitFor(() => expect(editorPrepareListener).toBeTypeOf("function"));
    await act(async () => {
      editorPrepareListener?.({
        payload: {
          id: "next-capture",
          path: "/tmp/next-capture.png",
          width: 800,
          height: 600,
        },
      });
      await Promise.resolve();
    });

    expect(screen.getByRole("button", { name: "移动截图" })).toHaveClass(
      "active",
    );
    expect(document.querySelector(".editor-stage canvas")).toHaveClass(
      "move-cursor",
    );
  });

  it("复制成功后关闭编辑器", async () => {
    await renderLoadedEditor();

    fireEvent.click(screen.getByRole("button", { name: "复制当前图片" }));

    await waitFor(() =>
      expect(editorApi.copyCaptureFile).toHaveBeenCalledWith(
        "/tmp/original.png",
      ),
    );
    expect(editorApi.storeEditorSnapshot).not.toHaveBeenCalled();
    expect(windowApi.hide).toHaveBeenCalledTimes(1);
  });

  it("待渲染的遮挡只导出一次，复制复用同一份图片", async () => {
    editorApi.saveCaptureAnnotations.mockResolvedValue({
      version: 3,
      path: null,
    });
    await renderLoadedEditor();
    fireEvent.click(screen.getByRole("button", { name: "复制当前图片" }));
    await waitFor(() => expect(windowApi.hide).toHaveBeenCalled());
    expect(editorApi.storeEditorSnapshot).toHaveBeenCalledWith(
      "capture-actions",
      expect.any(Uint8Array),
      3,
      true,
    );
    expect(editorApi.copyCaptureFile).not.toHaveBeenCalled();
    expect(editorApi.storeEditorSnapshot).toHaveBeenCalledTimes(1);
  });

  it("OCR 成功打开结果后关闭编辑器", async () => {
    await renderLoadedEditor();

    fireEvent.click(screen.getByRole("button", { name: "识别文字" }));

    await waitFor(() =>
      expect(editorApi.ocrRecognizeCapture).toHaveBeenCalled(),
    );
    expect(windowApi.hide).toHaveBeenCalledTimes(1);
  });

  it("翻译按钮要求 OCR 完成后自动翻译", async () => {
    await renderLoadedEditor();

    fireEvent.click(screen.getByRole("button", { name: "翻译截图" }));

    await waitFor(() =>
      expect(editorApi.ocrRecognizeCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          autoTranslate: true,
          force: false,
        }),
      ),
    );
    expect(windowApi.hide).toHaveBeenCalledTimes(1);
  });

  it("另存为成功后关闭编辑器", async () => {
    await renderLoadedEditor();
    editorApi.chooseCaptureSavePath.mockResolvedValue("/tmp/saved.png");
    editorApi.saveCaptureCopyFromFile.mockResolvedValue("/tmp/saved.png");

    fireEvent.click(screen.getByRole("button", { name: "另存为" }));

    await waitFor(() =>
      expect(editorApi.chooseCaptureSavePath).toHaveBeenCalledWith(
        "20261116155640.png",
      ),
    );
    await waitFor(() =>
      expect(editorApi.saveCaptureCopyFromFile).toHaveBeenCalledWith(
        "/tmp/original.png",
        "/tmp/saved.png",
      ),
    );
    expect(windowApi.hide).toHaveBeenCalledTimes(1);
  });

  it("取消另存为时保持编辑器打开", async () => {
    await renderLoadedEditor();
    editorApi.chooseCaptureSavePath.mockResolvedValue(null);

    fireEvent.click(screen.getByRole("button", { name: "另存为" }));

    await waitFor(() =>
      expect(editorApi.chooseCaptureSavePath).toHaveBeenCalled(),
    );
    expect(editorApi.saveCaptureCopyFromFile).not.toHaveBeenCalled();
    expect(windowApi.hide).not.toHaveBeenCalled();
  });

  it("再次打开编辑器保留样式，荧光笔颜色独立，遮挡提示历史保留原图", () => {
    const { unmount } = render(<CaptureEditor />);
    const select = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    const color = () => screen.getByLabelText("颜色");
    select("椭圆");
    fireEvent.change(color(), { target: { value: "#3b65c4" } });
    fireEvent.change(screen.getByLabelText("粗细"), { target: { value: "9" } });
    select("荧光笔");
    expect(color()).toHaveValue("#ffdc32");
    fireEvent.change(color(), { target: { value: "#9dec25" } });
    unmount();
    render(<CaptureEditor />);
    select("直线");
    expect(color()).toHaveValue("#3b65c4");
    expect(screen.getByLabelText("粗细")).toHaveValue("9");
    select("荧光笔");
    expect(color()).toHaveValue("#9dec25");
    select("实色遮挡");
    expect(screen.queryByLabelText("颜色")).toBeNull();
    expect(screen.getByText("历史保留原图")).toBeInTheDocument();
  });

  it("损坏或越界的画笔偏好回退到默认值", () => {
    localStorage.setItem(
      "corgibox.annotation.style.v1",
      JSON.stringify({ color: "bad", lineWidth: 99 }),
    );
    render(<CaptureEditor />);
    fireEvent.click(screen.getByRole("button", { name: "画笔" }));
    expect(screen.getByLabelText("颜色")).toHaveValue("#ff3b30");
    expect(screen.getByLabelText("粗细")).toHaveValue("4");
  });
});
