import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "./App";

const events = vi.hoisted(() => new Map<string, (v: string) => void>());
vi.mock("./lib/useAppEvent", () => ({
  useAppEvent: (name: string, handler: (v: string) => void) =>
    events.set(name, handler),
}));
describe("应用外壳", () => {
  it("翻译窗口跳转到 API Key，重新跳转不会清除未保存内容", async () => {
    render(<App />);
    act(() => events.get("navigate")?.("translation"));
    const input = await screen.findByPlaceholderText("尚未配置");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "draft" } });
    fireEvent.click(screen.getByRole("button", { name: "通用" }));
    act(() => events.get("navigate")?.("translation"));
    expect(await screen.findByDisplayValue("draft")).toHaveFocus();
  });
  it("可以在活动列表和日志页面之间切换", async () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { name: "全部记录" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("button", { name: "日志与诊断" }));

    expect(
      await screen.findByRole("heading", { name: "日志与诊断" }),
    ).toBeInTheDocument();
  });
});
