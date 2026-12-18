import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { AboutSettings } from "./AboutSettings";
import {
  checkForUpdates,
  setAutomatic,
  useAutomaticUpdates,
} from "../lib/updates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
function Screen() {
  const release = useAutomaticUpdates();
  return (
    <>
      {release && <span>提醒 {release}</span>}
      <AboutSettings currentVersion="0.2.15" />
    </>
  );
}

afterEach(() => {
  act(() => setAutomatic(false));
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("默认关闭，开启后检查，重复启动及聚焦不会频繁请求，关闭后停止计时", async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockResolvedValue({
    latestVersion: "0.2.15",
    available: false,
  });
  const screen1 = render(<Screen />);
  const toggle = screen.getByRole("switch", { name: "自动检查更新" });
  expect(toggle).not.toBeChecked();
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(toggle);
  });
  expect(toggle).toBeChecked();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(screen.getByText("当前已是最新版本")).toBeVisible();
  screen1.unmount();
  render(<Screen />);
  expect(screen.getByRole("switch")).toBeChecked();
  fireEvent.focus(window);
  const day = 86400000;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(day - 1);
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("switch"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(day);
  });
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("检查期间防重入，发现新版可跳转，网络失败保留上次可用版本", async () => {
  const mock = vi.mocked(invoke);
  mock.mockResolvedValueOnce({ latestVersion: "0.3.0", available: true });
  render(<Screen />);
  fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
  expect(screen.getByRole("button", { name: "正在检查…" })).toBeDisabled();
  void checkForUpdates();
  expect(await screen.findByText("提醒 0.3.0")).toBeVisible();
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("前往官网下载"));
  expect(invoke).toHaveBeenLastCalledWith("open_about_link", {
    link: "download",
  });
  mock.mockRejectedValueOnce("检查更新超时，请稍后重试");
  fireEvent.click(screen.getByText("检查更新"));
  expect(await screen.findByText(/检查更新超时/)).toBeVisible();
  expect(screen.getByText("发现新版本 v0.3.0")).toBeVisible();
  mock.mockResolvedValueOnce({ latestVersion: "0.2.15", available: false });
  fireEvent.click(screen.getByText("检查更新"));
  expect(await screen.findByText("当前已是最新版本")).toBeVisible();
  expect(screen.queryByText("前往官网下载")).toBeNull();
});

it("反馈入口只调用邮件动作，打开失败可手动使用邮箱", async () => {
  vi.mocked(invoke).mockRejectedValueOnce("无法打开邮件客户端");
  render(<Screen />);
  fireEvent.click(screen.getByText("写邮件反馈"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "无法打开邮件客户端",
  );
  expect(invoke).toHaveBeenCalledWith("open_about_link", { link: "feedback" });
  expect(screen.getByText("hicorgihome@163.com")).toBeVisible();
});

it("无需先检查更新也能打开官网", () => {
  vi.mocked(invoke).mockResolvedValueOnce(undefined);
  render(<Screen />);
  fireEvent.click(screen.getByRole("button", { name: "官方网站" }));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("open_about_link", { link: "website" });
});
