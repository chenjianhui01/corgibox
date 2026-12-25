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
const newRelease = {
  latestVersion: "0.3.0",
  available: true,
  arch: "arm64",
  publishedAt: "2026-05-09T12:00:00Z",
  notes: "## 改进\n- 优化截图工具\n- 支持 Intel",
  package: { name: "CorgiBox-v0.3.0-macos-arm64.dmg", size: 6815744 },
};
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
  mock.mockResolvedValueOnce(newRelease);
  render(<Screen />);
  fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
  expect(screen.getByRole("button", { name: "正在检查…" })).toBeDisabled();
  void checkForUpdates();
  expect(await screen.findByText("提醒 0.3.0")).toBeVisible();
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("前往 GitHub 下载"));
  expect(invoke).toHaveBeenLastCalledWith("open_about_link", {
    link: "download",
    version: "0.3.0",
  });
  mock.mockRejectedValueOnce("检查更新超时，请稍后重试");
  fireEvent.click(screen.getByText("检查更新"));
  expect(await screen.findByText(/检查更新超时/)).toBeVisible();
  expect(screen.getByText("发现新版本 v0.3.0")).toBeVisible();
  mock.mockResolvedValueOnce({ latestVersion: "0.2.15", available: false });
  fireEvent.click(screen.getByText("检查更新"));
  expect(await screen.findByText("当前已是最新版本")).toBeVisible();
  expect(screen.queryByText("前往 GitHub 下载")).toBeNull();
});

it("本机打开许可，不传路径或查询网络，失败时提示用户", async () => {
  vi.mocked(invoke).mockRejectedValueOnce("无法打开第三方许可文件");
  render(<Screen />);
  fireEvent.click(screen.getByRole("button", { name: "第三方开源许可" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("open_license_notices");
  expect(await screen.findByRole("alert")).toHaveTextContent("无法打开第三方许可文件");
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

it.each([
  ["GitHub 项目主页", "project"],
  ["GitHub Issues", "issues"],
  ["版本发布页", "releases"],
])("无需检查更新也可打开 %s", (name, link) => {
  vi.mocked(invoke).mockResolvedValueOnce(undefined);
  render(<Screen />);
  fireEvent.click(screen.getByRole("button", { name }));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("open_about_link", { link });
});

it("显示日期、更新摘要和匹配的安装包，跳过只影响指定版本的侧栏提醒", async () => {
  const mock = vi.mocked(invoke);
  mock.mockResolvedValueOnce(newRelease);
  render(<Screen />);
  await act(async () => {
    await checkForUpdates();
  });
  expect(screen.getByText(/优化截图工具/)).toBeVisible();
  expect(screen.getByText(/2026.*发布/)).toBeVisible();
  expect(screen.getByText("6.5 MB")).toBeVisible();
  expect(screen.getByText(newRelease.package.name)).toBeVisible();
  fireEvent.click(screen.getByText("跳过此版本"));
  expect(screen.queryByText("提醒 0.3.0")).toBeNull();
  expect(JSON.parse(localStorage.getItem("corgibox.updates")!).skipped).toBe(
    "0.3.0",
  );
  mock.mockResolvedValueOnce(newRelease);
  await act(async () => {
    await checkForUpdates(true);
  });
  expect(screen.queryByText("提醒 0.3.0")).toBeNull();
  fireEvent.click(screen.getByText("恢复提醒"));
  expect(screen.getByText("提醒 0.3.0")).toBeVisible();
  fireEvent.click(screen.getByText("跳过此版本"));
  mock.mockResolvedValueOnce({
    ...newRelease,
    latestVersion: "0.3.1",
    arch: "x86_64",
    package: null,
  });
  await act(async () => {
    await checkForUpdates(true);
  });
  expect(screen.getByText("提醒 0.3.1")).toBeVisible();
  expect(screen.getByText(/Intel（x86_64）/)).toBeVisible();
  expect(screen.getByText(/暂未找到适合/)).toBeVisible();
  expect(screen.queryByText("前往 GitHub 下载")).toBeNull();
  fireEvent.click(screen.getByText("查看完整发布说明"));
  expect(invoke).toHaveBeenLastCalledWith("open_about_link", {
    link: "download",
    version: "0.3.1",
  });
});

it("后台限流静默，手动失败有提示，依然可以访问发布页", async () => {
  const mock = vi.mocked(invoke);
  mock
    .mockResolvedValueOnce(newRelease)
    .mockRejectedValueOnce("GitHub 请求已达上限")
    .mockRejectedValueOnce("GitHub 请求已达上限");
  render(<Screen />);
  await act(async () => {
    await checkForUpdates(true);
  });
  await act(async () => {
    await checkForUpdates(true);
  });
  expect(screen.queryByText(/请求已达上限/)).toBeNull();
  await act(async () => {
    await checkForUpdates();
  });
  expect(screen.getByText(/请求已达上限/)).toBeVisible();
  expect(screen.getByText(/上次成功检查/)).toBeVisible();
  fireEvent.click(screen.getByText("版本发布页"));
  expect(invoke).toHaveBeenLastCalledWith("open_about_link", {
    link: "releases",
  });
});

it("限流时仅展示发布页核对的版本，失败后允许浏览器查看", async () => {
  const mock = vi.mocked(invoke);
  mock.mockResolvedValueOnce({
    ...newRelease,
    publishedAt: null,
    package: null,
    notes: "",
    retryAt: 1800000000,
  });
  render(<Screen />);
  await act(async () => {
    await checkForUpdates();
  });
  expect(screen.getByText(/已通过 GitHub 发布页/)).toBeVisible();
  expect(screen.getByText(/请在发布页选择/)).toBeVisible();
  expect(screen.queryByText(/1970|Invalid Date|暂未找到/)).toBeNull();
  fireEvent.click(screen.getByText("查看完整发布说明"));
  expect(mock).toHaveBeenLastCalledWith("open_about_link", {
    link: "download",
    version: newRelease.latestVersion,
  });
  mock.mockRejectedValueOnce("仓库可能尚未公开");
  await act(async () => {
    await checkForUpdates();
  });
  expect(screen.queryByText(/已通过 GitHub 发布页/)).toBeNull();
  fireEvent.click(screen.getByText("在浏览器查看版本"));
  expect(mock).toHaveBeenLastCalledWith("open_about_link", { link: "releases" });
});
