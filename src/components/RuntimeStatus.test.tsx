import { fireEvent, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { RuntimeStatus } from "./RuntimeStatus";
import { runtimeDiagnostics, openScreenCaptureSettings } from "../lib/tauri";

vi.mock("../lib/tauri", () => ({
  runtimeDiagnostics: vi.fn(),
  openScreenCaptureSettings: vi.fn(),
}));

it("检查权限，只有明确点击重试时才尝试注册失效快捷键", async () => {
  const shortcut = {
    label: "截图",
    accelerator: "Alt+A",
    registered: false,
    error: null,
  };
  const result = {
    screenRecording: true,
    accessibility: false,
    shortcuts: [shortcut],
  };
  vi.mocked(runtimeDiagnostics)
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce({
      ...result,
      shortcuts: [{ ...shortcut, registered: true }],
    });
  vi.mocked(openScreenCaptureSettings).mockResolvedValue(undefined);
  render(<RuntimeStatus />);
  fireEvent.click(await screen.findByText("1 个快捷键未注册"));
  expect(runtimeDiagnostics).toHaveBeenCalledWith(false);
  expect(openScreenCaptureSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("打开系统设置"));
  expect(openScreenCaptureSettings).toHaveBeenCalledWith(true);
  fireEvent.click(screen.getByText("重试未注册项"));
  expect(await screen.findByText("1 个快捷键已注册")).toBeInTheDocument();
  expect(runtimeDiagnostics).toHaveBeenLastCalledWith(true);
  expect(screen.queryByText("重试未注册项")).toBeNull();
});
