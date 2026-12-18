import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PinnedCapture, pinGeometry } from "./PinnedCapture";

const api = vi.hoisted(() => ({
  loadPinImage: vi.fn(),
  readPinViewport: vi.fn(),
  setPinFrame: vi.fn(),
  setPinNotice: vi.fn().mockResolvedValue(undefined),
  copyCaptureFile: vi.fn(),
  captureSaveFileName: () => "pin.png",
  chooseCaptureSavePath: vi.fn(),
  saveCaptureCopyFromFile: vi.fn(),
  openCaptureEditor: vi.fn(),
  ocrRecognizeCapture: vi.fn(),
}));
const host = vi.hoisted(() => ({
  popup: vi.fn(),
  menu: vi.fn(),
  close: vi.fn(),
  startDragging: vi.fn(),
  setSize: vi.fn(),
  setPosition: vi.fn(),
  outerPosition: async () => ({ x: 120, y: 100 }),
  scaleFactor: async () => 2,
}));
vi.mock("../lib/tauri", () => api);
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: host.menu } }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => host,
}));

describe("桌面贴图", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("PointerEvent", MouseEvent);
    history.replaceState({}, "", "/?window=pin&id=test&path=old.png");
    api.loadPinImage.mockResolvedValue({
      path: "masked.png",
      width: 800,
      height: 600,
    });
    api.readPinViewport.mockResolvedValue({
      x: 120,
      y: 100,
      width: 2560,
      height: 1440,
      scale: 2,
    });
    api.setPinFrame.mockResolvedValue(undefined);
    host.menu.mockResolvedValue({ popup: host.popup, close: vi.fn() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    history.replaceState({}, "", "/");
  });

  it("按原图像素恢复，超长图及负坐标显示器内保留可见窗口", () => {
    const area = {
      position: { x: -2880, y: -750 },
      size: { width: 2880, height: 1700 },
    };
    const bounds = pinGeometry(
      { width: 800, height: 5000 },
      area,
      2,
      1,
      { x: -130, y: 0 },
      { x: 0.5, y: 0.5 },
    );
    expect(bounds).toMatchObject({
      width: 400,
      height: 2500,
      x: -800,
      y: -750,
      w: 800,
      h: 1700,
    });
    expect(bounds.top).toBeLessThan(0);
  });
  it("⌘C 与 ⌘S 操作已遮挡版本，取消另存时不写文件", async () => {
    render(<PinnedCapture />);
    await screen.findByLabelText("桌面贴图");
    expect(api.loadPinImage).toHaveBeenCalledWith("test", true);
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    await waitFor(() =>
      expect(api.copyCaptureFile).toHaveBeenCalledWith("masked.png"),
    );
    api.chooseCaptureSavePath.mockResolvedValueOnce(null);
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() =>
      expect(api.chooseCaptureSavePath).toHaveBeenCalledOnce(),
    );
    expect(api.saveCaptureCopyFromFile).not.toHaveBeenCalled();
    api.chooseCaptureSavePath.mockResolvedValueOnce("/test/new.png");
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() =>
      expect(api.saveCaptureCopyFromFile).toHaveBeenCalledWith(
        "masked.png",
        "/test/new.png",
      ),
    );
  });
  it("未完成渲染时禁止复制旧图", async () => {
    render(<PinnedCapture />);
    await screen.findByLabelText("桌面贴图");
    api.loadPinImage.mockRejectedValueOnce("标注尚未渲染");
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    await screen.findByText("标注尚未渲染");
    expect(api.copyCaptureFile).not.toHaveBeenCalled();
  });
  it("右键菜单使用当前记录编辑、识别、翻译", async () => {
    render(<PinnedCapture />);
    fireEvent.contextMenu(screen.getByRole("main"));
    await waitFor(() => expect(host.popup).toHaveBeenCalled());
    const items = host.menu.mock.calls[0][0].items;
    expect(
      items.map((i: { text?: string; item?: string }) => i.text || i.item),
    ).toEqual([
      "复制图片",
      "另存为",
      "Separator",
      "编辑标注",
      "识别文字",
      "翻译文字",
    ]);
    await act(async () => {
      items[3].action();
    });
    await waitFor(() =>
      expect(api.openCaptureEditor).toHaveBeenCalledWith("test"),
    );
    await act(async () => {
      items[4].action();
    });
    await waitFor(() =>
      expect(api.ocrRecognizeCapture).toHaveBeenCalledWith(
        expect.objectContaining({ captureId: "test", autoTranslate: false }),
      ),
    );
    await act(async () => {
      items[5].action();
    });
    await waitFor(() =>
      expect(api.ocrRecognizeCapture).toHaveBeenCalledWith(
        expect.objectContaining({ captureId: "test", autoTranslate: true }),
      ),
    );
  });
  async function prepareZoom() {
    vi.stubGlobal("innerWidth", 400);
    vi.stubGlobal("innerHeight", 300);
    render(<PinnedCapture />);
    return screen.findByLabelText("桌面贴图");
  }
  it("滚轮等比缩放，双击恢复 Retina 原始尺寸，单击不触发拖动", async () => {
    const el = await prepareZoom();
    fireEvent.pointerDown(el, { button: 0 });
    fireEvent.pointerUp(el);
    expect(host.startDragging).not.toHaveBeenCalled();
    fireEvent.wheel(el, { deltaY: -100, clientX: 100, clientY: 120 });
    await waitFor(() => expect(api.setPinFrame).toHaveBeenCalled());
    expect(api.setPinFrame.mock.calls[0][0].w).toBeGreaterThan(800);
    expect(api.setPinFrame.mock.calls[0][0].w).toBeLessThan(1080);
    expect(host.setSize).not.toHaveBeenCalled();
    expect(host.setPosition).not.toHaveBeenCalled();
    fireEvent.doubleClick(el, { clientX: 100, clientY: 120 });
    await waitFor(() =>
      expect(api.setPinFrame).toHaveBeenLastCalledWith(
        expect.objectContaining({ w: 800, h: 600 }),
      ),
    );
  });
  it("连续滚动锁定同一图片锚点，合并事件且保留累计倍率", async () => {
    const el = await prepareZoom();
    for (let i = 0; i < 10; i++) {
      fireEvent.wheel(el, {
        deltaY: -10,
        clientX: 160 + i * 4,
        clientY: 90 + i,
      });
    }
    await waitFor(() =>
      expect(api.setPinFrame).toHaveBeenLastCalledWith(
        expect.objectContaining({ w: 1080, h: 810 }),
      ),
    );
    expect(api.readPinViewport).toHaveBeenCalledOnce();
    const widths: number[] = [];
    for (const [b] of api.setPinFrame.mock.calls) {
      widths.push(b.w);
      expect(Math.abs(b.x + b.w * 0.4 - 440)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(b.y + b.h * 0.3 - 280)).toBeLessThanOrEqual(0.5);
    }
    // 取整时宽度相同的两帧，高度仍可能变化。
    expect(widths).toEqual([...widths].sort((a, b) => a - b));
    const sizes = api.setPinFrame.mock.calls.map(([b]) =>
      [b.w, b.h, b.x, b.y].join(","),
    );
    expect(new Set(sizes).size).toBe(sizes.length);
  });
  it("小贴图窗口紧贴图片且锚点不动", () => {
    const b = pinGeometry(
      { width: 800, height: 600 },
      { position: { x: 0, y: 0 }, size: { width: 2560, height: 1440 } },
      2,
      0.25,
      { x: 800, y: 400 },
      { x: 0.2, y: 0.8 },
    );
    expect(b).toMatchObject({
      w: 200,
      h: 150,
      left: 0,
      top: 0,
      fillsWindow: true,
    });
    expect(b.x + 2 * (b.left + b.width * 0.2)).toBe(800);
    expect(b.y + 2 * (b.top + b.height * 0.8)).toBe(400);
  });
  it("窗口跟随贴图缩到原最小尺寸以内", async () => {
    const el = await prepareZoom();
    for (let i = 0; i < 5; i++) {
      fireEvent.wheel(el, { deltaY: 100, clientX: 200, clientY: 150 });
    }
    await waitFor(() =>
      expect(api.setPinFrame).toHaveBeenLastCalledWith(
        expect.objectContaining({
          w: 179,
          h: 134,
          width: 89.5,
          height: 67,
          fillsWindow: true,
        }),
      ),
    );
  });
  it("滚轮连续缩小停在原图的 10%，仍可立即反向放大", async () => {
    const el = await prepareZoom();
    const wheel = (deltaY: number) =>
      fireEvent.wheel(el, { deltaY, clientX: 200, clientY: 150 });
    for (let i = 0; i < 14; i++) wheel(120);
    await screen.findByText("10%");
    await waitFor(() =>
      expect(api.setPinFrame).toHaveBeenLastCalledWith(
        expect.objectContaining({
          w: 80,
          h: 60,
          width: 40,
          height: 30,
          fillsWindow: true,
        }),
      ),
    );
    for (const [frame] of api.setPinFrame.mock.calls)
      expect(frame.zoom).toBeGreaterThanOrEqual(0.1);
    wheel(120);
    wheel(-120);
    await waitFor(() =>
      expect(api.setPinFrame.mock.calls.at(-1)?.[0].width).toBeGreaterThan(40),
    );
  });
  it("超长图打开及拖动边缘不低于 10%，空间恢复后重新适配", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    api.loadPinImage.mockResolvedValueOnce({
      path: "long.png",
      width: 1200,
      height: 10000,
    });
    await prepareZoom();
    expect(api.setPinFrame).toHaveBeenLastCalledWith(
      expect.objectContaining({
        width: 60,
        height: 500,
        top: 0,
        left: 170,
        zoom: 0.1,
      }),
      true,
    );
    vi.stubGlobal("innerHeight", 600);
    fireEvent.resize(window);
    expect(api.setPinFrame).toHaveBeenLastCalledWith(null, true);
    vi.stubGlobal("innerHeight", 240);
    fireEvent.resize(window);
    expect(api.setPinFrame).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 60, height: 500, top: 0, zoom: 0.1 }),
      true,
    );
  });
  it("小图的缩放提示显示在窗口外，放大后移除", async () => {
    const el = await prepareZoom();
    vi.stubGlobal("innerWidth", 40);
    vi.stubGlobal("innerHeight", 30);
    fireEvent.resize(window);
    fireEvent.wheel(el, { deltaY: 100, clientX: 20, clientY: 15 });
    await waitFor(() => expect(api.setPinNotice).toHaveBeenCalledWith("10%"));
    expect(screen.queryByText("10%")).toBeNull();
    vi.stubGlobal("innerWidth", 400);
    vi.stubGlobal("innerHeight", 300);
    fireEvent.resize(window);
    expect(api.setPinNotice).toHaveBeenLastCalledWith("");
  });
  it("结束交互后丢弃迟到的窗口测量结果", async () => {
    let done!: (viewport: unknown) => void;
    api.readPinViewport.mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    const el = await prepareZoom();
    fireEvent.wheel(el, { deltaY: -100, clientX: 100, clientY: 80 });
    fireEvent.pointerDown(el, { button: 0 });
    await act(async () => {
      done({ x: 120, y: 100, width: 2560, height: 1440, scale: 2 });
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(api.setPinFrame).not.toHaveBeenCalled();
  });
});
