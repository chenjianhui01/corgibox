import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureToast } from "./CaptureToast";

const toastApi = vi.hoisted(() => ({
  getCaptureToast: vi.fn(),
  showWindow: vi.fn(),
  openScreenCaptureSettings: vi.fn(),
  hide: vi.fn(),
  emit: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("../lib/tauri", () => ({
  getCaptureToast: toastApi.getCaptureToast,
  showWindow: toastApi.showWindow,
  openScreenCaptureSettings: toastApi.openScreenCaptureSettings,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    hide: toastApi.hide,
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit: toastApi.emit,
  listen: vi.fn(
    async (
      event: string,
      handler: (payload: { payload: unknown }) => void,
    ) => {
      toastApi.listeners.set(event, handler);
      return () => toastApi.listeners.delete(event);
    },
  ),
}));

describe("截图操作提示", () => {
  beforeEach(() => {
    toastApi.getCaptureToast.mockReset();
    toastApi.getCaptureToast.mockResolvedValue(null);
    toastApi.showWindow.mockReset();
    toastApi.showWindow.mockResolvedValue(undefined);
    toastApi.openScreenCaptureSettings.mockReset();
    toastApi.openScreenCaptureSettings.mockResolvedValue(undefined);
    toastApi.hide.mockReset();
    toastApi.hide.mockResolvedValue(undefined);
    toastApi.emit.mockReset();
    toastApi.emit.mockResolvedValue(undefined);
    toastApi.listeners.clear();
  });

  it("显示并更新截图动作结果", async () => {
    toastApi.getCaptureToast.mockResolvedValue({
      id: "toast-1",
      message: "已保存 CorgiBox.png",
      tone: "success",
      durationMs: 0,
      actionLabel: null,
      action: null,
    });
    render(<CaptureToast />);

    expect(await screen.findByText("操作完成")).toBeInTheDocument();
    expect(screen.getByText("已保存 CorgiBox.png")).toBeInTheDocument();

    await waitFor(() =>
      expect(toastApi.listeners.get("capture-toast")).toBeTypeOf("function"),
    );
    await act(async () => {
      toastApi.listeners.get("capture-toast")?.({
        payload: {
          id: "toast-2",
          message: "贴图失败；截图已保留在历史记录",
          tone: "error",
          durationMs: 0,
          actionLabel: "打开历史",
          action: "openHistory",
        },
      });
      await Promise.resolve();
    });

    expect(await screen.findByText("操作未完成")).toBeInTheDocument();
    expect(
      screen.getByText("贴图失败；截图已保留在历史记录"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开历史" }));
    await waitFor(() => expect(toastApi.showWindow).toHaveBeenCalledWith("main"));
    expect(toastApi.emit).toHaveBeenCalledWith("navigate", "activity");
  });

  it("关闭按钮隐藏提示窗口", async () => {
    toastApi.getCaptureToast.mockResolvedValue({
      id: "toast-1",
      message: "已取消保存，截图仍保留在历史记录",
      tone: "info",
      durationMs: 0,
      actionLabel: "打开历史",
      action: "openHistory",
    });
    render(<CaptureToast />);

    fireEvent.click(
      await screen.findByRole("button", { name: "关闭提示" }),
    );
    await waitFor(() => expect(toastApi.hide).toHaveBeenCalledTimes(1));
  });
});
