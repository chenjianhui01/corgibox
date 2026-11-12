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
}));
const editorApi = vi.hoisted(() => ({
  getEditorSession: vi.fn(),
}));
const eventApi = vi.hoisted(() => ({
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: windowApi.startDragging,
    hide: vi.fn(),
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: eventApi.listen,
}));

vi.mock("../lib/tauri", () => ({
  chooseCaptureSavePath: vi.fn(),
  copyCaptureFile: vi.fn(),
  getCaptureImage: vi.fn(),
  getEditorSession: editorApi.getEditorSession,
  ocrRecognizeCapture: vi.fn(),
  pinCaptureSnapshotFromFile: vi.fn(),
  saveCaptureAnnotationFromFile: vi.fn(),
  saveCaptureCopyFromFile: vi.fn(),
  storeEditorSnapshot: vi.fn(),
  writeDiagnosticLog: vi.fn(),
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
    Object.defineProperty(window, "PointerEvent", {
      configurable: true,
      value: MouseEvent,
    });
    windowApi.startDragging.mockReset();
    windowApi.startDragging.mockResolvedValue(undefined);
    editorApi.getEditorSession.mockReset();
    editorApi.getEditorSession.mockResolvedValue(null);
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
  });

  afterEach(() => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  });

  it("点击非交互背景时可以移动窗口", async () => {
    render(<CaptureEditor />);

    fireEvent.pointerDown(screen.getByRole("main"), {
      button: 0,
    });

    await waitFor(() =>
      expect(windowApi.startDragging).toHaveBeenCalledTimes(1),
    );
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
    expect(screen.getByText("32px")).toBeInTheDocument();
    expect(screen.queryByLabelText("粗细")).not.toBeInTheDocument();

    fireEvent.change(fontSize, { target: { value: "48" } });
    expect(fontSize).toHaveValue("48");
    expect(screen.getByText("48px")).toBeInTheDocument();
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
    act(() => {
      editorPrepareListener?.({
        payload: {
          id: "next-capture",
          path: "/tmp/next-capture.png",
          width: 800,
          height: 600,
        },
      });
    });

    expect(screen.getByRole("button", { name: "移动截图" })).toHaveClass(
      "active",
    );
    expect(document.querySelector(".editor-stage canvas")).toHaveClass(
      "move-cursor",
    );
  });
});
