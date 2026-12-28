import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GifSettings } from "./GifSettings";
import { GifThumbnail } from "../components/GifThumbnail";
import { GifPreview } from "./GifPreview";
import { defaultAppSettings } from "../lib/tauri";
import type { ActivityRecord } from "../types";
const { invoke, confirm } = vi.hoisted(() => ({
  invoke: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm, save: vi.fn() }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("关闭历史时保留预览并禁用隐藏预览选项", () => {
  const change = vi.fn();
  const options = { ...defaultAppSettings.gif!, preview: false };
  const { rerender } = render(
    <GifSettings options={options} change={change} />,
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "将 GIF 保存到历史记录" }),
  );
  expect(change).toHaveBeenCalledWith({
    ...options,
    history: false,
    preview: true,
  });
  rerender(<GifSettings options={change.mock.calls[0][0]} change={change} />);
  const check = screen.getByRole("checkbox", { name: "录制结束后打开预览" });
  expect(check).toBeChecked();
  expect(check).toBeDisabled();
});

it("仅悬停时播放一张动图，滚动立即恢复静态封面", () => {
  vi.useFakeTimers();
  const item = {
    id: "gif-test",
    mode: "gif",
    path: "one.gif",
  } as ActivityRecord;
  const { container } = render(
    <>
      <GifThumbnail grid item={item} poster="a.png" />
      <GifThumbnail
        grid
        item={{ ...item, id: "gif-two", path: "two.gif" }}
        poster="b.png"
      />
    </>,
  );
  const [a, b] = container.querySelectorAll("img");
  fireEvent.mouseEnter(a.parentElement!);
  act(() => vi.advanceTimersByTime(299));
  expect(a).toHaveAttribute("src", "a.png");
  act(() => vi.advanceTimersByTime(1));
  expect(a).toHaveAttribute("src", "one.gif");
  fireEvent.mouseEnter(b.parentElement!);
  act(() => vi.advanceTimersByTime(300));
  expect(a).toHaveAttribute("src", "a.png");
  expect(b).toHaveAttribute("src", "two.gif");
  fireEvent.scroll(document);
  expect(b).toHaveAttribute("src", "b.png");
});

it("临时动图可以直接复制，不能暴露即将销毁的文件引用，重录须确认", async () => {
  invoke.mockResolvedValueOnce({
    id: "gif-test",
    path: "test.gif",
    width: 640,
    height: 320,
    meta: { duration: 1100, bytes: 3000, fps: 8 },
    temporary: true,
  });
  confirm.mockResolvedValueOnce(false);
  render(<GifPreview />);
  await screen.findByRole("button", { name: "复制 GIF" });
  expect(screen.queryByRole("button", { name: "复制文件" })).toBeNull();
  fireEvent.keyDown(window, { key: "c", metaKey: true });
  await screen.findByText("已复制 GIF");
  expect(invoke).toHaveBeenCalledWith("copy_gif", { file: false });
  fireEvent.click(screen.getByRole("button", { name: "重录" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("超过 10 MiB 的 GIF 悬停仍显示静态封面", () => {
  vi.useFakeTimers();
  const item = {
    id: "gif-large",
    path: "large.gif",
    gif: { bytes: 10 * 1024 * 1024 + 1, duration: 1000, fps: 8 },
  } as ActivityRecord;
  const { container } = render(
    <GifThumbnail grid item={item} poster="still.png" />,
  );
  const image = container.querySelector("img")!;
  fireEvent.mouseEnter(image.parentElement!);
  act(() => vi.advanceTimersByTime(1000));
  expect(image).toHaveAttribute("src", "still.png");
});

it("未保存的录制按 Esc 可返回继续查看", async () => {
  invoke.mockResolvedValueOnce({
    id: "gif-unsaved",
    path: "test.gif",
    width: 400,
    height: 300,
    meta: { duration: 1100, bytes: 3000, fps: 8 },
    temporary: true,
  });
  render(<GifPreview />);
  await screen.findByRole("button", { name: "复制 GIF" });
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "继续查看" }));
  expect(screen.queryByText("丢弃动图")).toBeNull();
  expect(screen.getByRole("button", { name: "复制 GIF" })).toBeEnabled();
});

it("预设仅覆盖帧率和长边", () => {
  const change = vi.fn();
  const options = {
    ...defaultAppSettings.gif!,
    seconds: 15,
    countdown: 5,
    cursor: false,
  };
  render(<GifSettings options={options} change={change} />);
  fireEvent.click(screen.getByRole("button", { name: /高清/ }));
  expect(change).toHaveBeenCalledWith({ ...options, fps: 10, maxEdge: 1280 });
});
