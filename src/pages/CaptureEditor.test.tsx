import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureEditor } from "./CaptureEditor";

const windowApi = vi.hoisted(() => ({
  startDragging: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: windowApi.startDragging,
    hide: vi.fn(),
  }),
}));

describe("截图编辑器窗口拖动", () => {
  beforeEach(() => {
    Object.defineProperty(window, "PointerEvent", {
      configurable: true,
      value: MouseEvent,
    });
    windowApi.startDragging.mockReset();
    windowApi.startDragging.mockResolvedValue(undefined);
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
});
