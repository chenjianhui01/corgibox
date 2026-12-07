import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnnotationCanvas,
  type AnnotationCanvasHandle,
} from "./AnnotationCanvas";

describe("AnnotationCanvas", () => {
  const clearRect = vi.fn();
  const fillText = vi.fn();
  const strokeRect = vi.fn();
  let context: CanvasRenderingContext2D;

  beforeEach(() => {
    clearRect.mockReset();
    fillText.mockReset();
    strokeRect.mockReset();
    Object.defineProperty(window, "PointerEvent", {
      configurable: true,
      value: MouseEvent,
    });
    context = {
      arc: vi.fn(),
      beginPath: vi.fn(),
      clearRect,
      createPattern: vi.fn(() => ({})),
      drawImage: vi.fn(),
      fill: vi.fn(),
      fillText,
      lineTo: vi.fn(),
      moveTo: vi.fn(),
      restore: vi.fn(),
      save: vi.fn(),
      stroke: vi.fn(),
      strokeRect,
      textAlign: "left",
      textBaseline: "alphabetic",
    } as unknown as CanvasRenderingContext2D;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: vi.fn(() => context),
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "setPointerCapture", {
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

  it("撤销和重做后都会重新绘制画布", async () => {
    const ref = createRef<AnnotationCanvasHandle>();
    const { container } = render(
      <AnnotationCanvas
        ref={ref}
        source={{
          id: "capture-1",
          imageSource: "asset://capture.png",
          imageWidth: 800,
          imageHeight: 600,
          logicalWidth: 800,
          logicalHeight: 600,
        }}
        tool="rect"
        color="#ff3b30"
        lineWidth={4}
        fontSize={32}
      />,
    );
    const canvas = container.querySelector("canvas")!;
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
    vi.spyOn(canvas.parentElement!, "getBoundingClientRect").mockReturnValue({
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
    await waitFor(() => expect(clearRect).toHaveBeenCalled());

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 1,
      clientX: 20,
      clientY: 20,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      clientX: 200,
      clientY: 160,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    await waitFor(() => expect(strokeRect).toHaveBeenCalled());

    const beforeUndo = clearRect.mock.calls.length;
    act(() => ref.current?.undo());
    await waitFor(() =>
      expect(clearRect.mock.calls.length).toBeGreaterThan(beforeUndo),
    );

    const beforeRedo = clearRect.mock.calls.length;
    act(() => ref.current?.redo());
    await waitFor(() =>
      expect(clearRect.mock.calls.length).toBeGreaterThan(beforeRedo),
    );
  });

  it("文字输入内容和最终文字都使用左上角坐标", async () => {
    const { container } = render(
      <AnnotationCanvas
        source={{
          id: "capture-text",
          imageSource: "asset://capture.png",
          imageWidth: 800,
          imageHeight: 600,
          logicalWidth: 800,
          logicalHeight: 600,
        }}
        tool="text"
        color="#ff3b30"
        lineWidth={4}
        fontSize={32}
      />,
    );
    const canvas = container.querySelector("canvas")!;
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
    vi.spyOn(canvas.parentElement!, "getBoundingClientRect").mockReturnValue({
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
    await waitFor(() => expect(clearRect).toHaveBeenCalled());

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 120,
    });
    const input = await waitFor(() => {
      const element = container.querySelector<HTMLInputElement>(
        ".editor-text-input",
      );
      expect(element).not.toBeNull();
      return element!;
    });
    expect(input).toHaveStyle({ left: "91px", top: "113px" });
    fireEvent.change(input, { target: { value: "Hello" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(fillText).toHaveBeenCalledWith("Hello", 100, 120),
    );
    expect(context.textAlign).toBe("left");
    expect(context.textBaseline).toBe("top");
  });

  it("选择对象后可以移动、删除并撤销", async () => {
    const ref = createRef<AnnotationCanvasHandle>();
    const onSelectionChange = vi.fn();
    const { container } = render(
      <AnnotationCanvas
        ref={ref}
        source={{
          id: "capture-object",
          imageSource: "asset://capture.png",
          imageWidth: 800,
          imageHeight: 600,
          logicalWidth: 800,
          logicalHeight: 600,
          initialShapes: [
            {
              tool: "rect",
              color: "#ff3b30",
              lineWidth: 4,
              points: [
                { x: 20, y: 20 },
                { x: 200, y: 160 },
              ],
            },
          ],
        }}
        tool="select"
        color="#ff3b30"
        lineWidth={4}
        fontSize={32}
        onSelectionChange={onSelectionChange}
      />,
    );
    const canvas = container.querySelector("canvas")!;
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
    await waitFor(() => expect(clearRect).toHaveBeenCalled());

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 80,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      clientX: 140,
      clientY: 110,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1 });

    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith(true));
    const moved = ref.current?.getShapes()[0].points ?? [];
    expect(moved[0].x).toBeCloseTo(60);
    expect(moved[0].y).toBeCloseTo(50);
    expect(moved[1].x).toBeCloseTo(240);
    expect(moved[1].y).toBeCloseTo(190);

    fireEvent.keyDown(window, { key: "Delete" });
    await waitFor(() => expect(ref.current?.getShapes()).toHaveLength(0));

    act(() => ref.current?.undo());
    expect(ref.current?.getShapes()[0].points[0].x).toBeCloseTo(60);
    expect(ref.current?.getShapes()[0].points[0].y).toBeCloseTo(50);
    act(() => ref.current?.undo());
    expect(ref.current?.getShapes()[0].points[0]).toEqual({ x: 20, y: 20 });
  });

  it("双击文字可以重新编辑且保持原坐标", async () => {
    const ref = createRef<AnnotationCanvasHandle>();
    const { container } = render(
      <AnnotationCanvas
        ref={ref}
        source={{
          id: "capture-text-edit",
          imageSource: "asset://capture.png",
          imageWidth: 800,
          imageHeight: 600,
          logicalWidth: 800,
          logicalHeight: 600,
          initialShapes: [
            {
              tool: "text",
              color: "#ff3b30",
              lineWidth: 4,
              fontSize: 32,
              points: [{ x: 100, y: 120 }],
              text: "Hello",
            },
          ],
        }}
        tool="select"
        color="#ff3b30"
        lineWidth={4}
        fontSize={32}
      />,
    );
    const canvas = container.querySelector("canvas")!;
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
    vi.spyOn(canvas.parentElement!, "getBoundingClientRect").mockReturnValue({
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
    await waitFor(() => expect(clearRect).toHaveBeenCalled());

    fireEvent.doubleClick(canvas, { clientX: 110, clientY: 130 });
    const input = await waitFor(() => {
      const element = container.querySelector<HTMLInputElement>(
        ".editor-text-input",
      );
      expect(element).not.toBeNull();
      return element!;
    });
    expect(input).toHaveValue("Hello");
    fireEvent.change(input, { target: { value: "Updated" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(ref.current?.getShapes()[0].text).toBe("Updated"));
    expect(ref.current?.getShapes()[0].points).toEqual([{ x: 100, y: 120 }]);
  });
});
