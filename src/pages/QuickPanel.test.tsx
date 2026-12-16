import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QuickPanel } from "./QuickPanel";

const api = vi.hoisted(() => ({
  listActivities: vi.fn(),
  copyActivity: vi.fn(),
  getClipboardPreview: vi.fn(),
  close: vi.fn(),
}));
vi.mock("../lib/tauri", () => api);
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ close: api.close }),
}));

describe("剪贴板快速面板", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listActivities.mockResolvedValue([
      { id: "1", text: "一号", createdAt: "2026-12-12" },
      { id: "2", text: "二号", createdAt: "2026-12-11" },
    ]);
    api.getClipboardPreview.mockResolvedValue({ text: "二号完整内容" });
  });
  it("聚焦搜索，键盘选择预览并复制后退出", async () => {
    render(<QuickPanel />);
    await screen.findByText("一号");
    const input = screen.getByRole("textbox");
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: " " });
    expect(await screen.findByText("二号完整内容")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(api.close).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(api.copyActivity).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(api.close).toHaveBeenCalledOnce());
    expect(api.copyActivity).toHaveBeenCalledWith("2");
  });
  it("兼容 WebKit 先输入空格再发送 229 键码的顺序", async () => {
    render(<QuickPanel />);
    await screen.findByText("一号");
    const field = screen.getByRole("textbox");
    const space = (isComposing: boolean) =>
      new InputEvent("beforeinput", {
        data: " ",
        inputType: "insertText",
        cancelable: true,
        bubbles: true,
        isComposing,
      });
    expect(fireEvent(field, space(true))).toBe(true);
    expect(fireEvent(field, space(false))).toBe(false);
    fireEvent.keyDown(field, { key: " ", code: "Space", keyCode: 229 });
    await screen.findByText("返回列表");
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.change(field, { target: { value: "第一段" } });
    expect(fireEvent(field, space(false))).toBe(true);
  });
  it("按类型查询，搜索时允许输入数字和空格", async () => {
    render(<QuickPanel />);
    fireEvent.click(screen.getByRole("button", { name: "图片" }));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "abc 123" } });
    await waitFor(() =>
      expect(api.listActivities).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "clipboard",
          clipboardType: "image",
          query: "abc 123",
        }),
      ),
    );
    await screen.findByText("二号");
    fireEvent.keyDown(input, { key: "1" });
    expect(api.copyActivity).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "1", metaKey: true });
    expect(api.copyActivity).toHaveBeenCalledWith("1");
  });
  it("复制失败时保持窗口并显示错误", async () => {
    api.copyActivity.mockRejectedValueOnce(new Error("无法复制"));
    render(<QuickPanel />);
    fireEvent.click(await screen.findByText("一号"));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法复制");
    expect(api.close).not.toHaveBeenCalled();
  });
});
