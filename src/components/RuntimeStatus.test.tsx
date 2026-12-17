import { fireEvent, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { SystemPermissions } from "./RuntimeStatus";
import { runtimeDiagnostics, openScreenCaptureSettings } from "../lib/tauri";

vi.mock("../lib/tauri", () => ({
  runtimeDiagnostics: vi.fn(),
  openScreenCaptureSettings: vi.fn(),
}));

it("两项权限直接展示，点击对应入口后跳转，返回应用自动复查", async () => {
  const result = {
    screenRecording: false,
    accessibility: false,
    shortcuts: [],
  };
  vi.mocked(runtimeDiagnostics)
    .mockResolvedValueOnce(result)
    .mockResolvedValue({ ...result, screenRecording: true });
  vi.mocked(openScreenCaptureSettings).mockResolvedValue(undefined);
  render(<SystemPermissions />);
  expect(await screen.findAllByText("未授权")).toHaveLength(2);
  expect(openScreenCaptureSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("打开屏幕录制系统设置"));
  expect(openScreenCaptureSettings).toHaveBeenLastCalledWith(false);
  fireEvent.click(screen.getByLabelText("打开辅助功能系统设置"));
  expect(openScreenCaptureSettings).toHaveBeenLastCalledWith(true);
  fireEvent.focus(window);
  expect(await screen.findByText("已授权")).toBeVisible();
  expect(screen.queryByLabelText("打开屏幕录制系统设置")).toBeNull();
  expect(runtimeDiagnostics).toHaveBeenLastCalledWith(false);
});
it("权限读取失败时可以重试，未获得检查结果不误报未授权", async () => {
  vi.mocked(runtimeDiagnostics)
    .mockRejectedValueOnce("不可用")
    .mockResolvedValue({
      screenRecording: true,
      accessibility: true,
      shortcuts: [],
    });
  render(<SystemPermissions />);
  expect(await screen.findByRole("alert")).toHaveTextContent("不可用");
  expect(screen.queryByText("未授权")).toBeNull();
  fireEvent.click(screen.getByText("重新检查"));
  expect(await screen.findAllByText("已授权")).toHaveLength(2);
});

it("权限不变时手动复查仍显示完成时间和授权数，检查过程中禁用重复点击", async () => {
  const result = { screenRecording: true, accessibility: false, shortcuts: [] };
  let resolve!: (value: typeof result) => void;
  vi.mocked(runtimeDiagnostics)
    .mockResolvedValueOnce(result)
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
  render(<SystemPermissions />);
  await screen.findByText("已授权");
  expect(screen.queryByText(/检查完成/)).toBeNull();
  const check = screen.getByRole("button", { name: "重新检查" });
  fireEvent.click(check);
  expect(check).toBeDisabled();
  expect(check).toHaveTextContent("检查中");
  resolve(result);
  expect(
    await screen.findByText(/\d{2}:\d{2}:\d{2} 检查完成 · 已授权 1\/2 项/),
  ).toBeVisible();
  expect(check).toBeEnabled();
  expect(runtimeDiagnostics).toHaveBeenLastCalledWith(false);
  vi.mocked(runtimeDiagnostics).mockRejectedValueOnce("权限服务不可用");
  fireEvent.click(check);
  expect(await screen.findByRole("alert")).toHaveTextContent("权限服务不可用");
  expect(screen.queryByText(/检查完成/)).toBeNull();
  expect(check).toBeEnabled();
});
