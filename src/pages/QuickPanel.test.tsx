import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QuickPanel } from "./QuickPanel";

const api = vi.hoisted(() => ({
  tauri: false,
  listActivities: vi.fn(),
  listeners: new Map<string, (event: unknown) => void>(),
}));

vi.mock("../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri")>();
  return {
    ...actual,
    isTauri: () => api.tauri,
    listActivities: api.listActivities,
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, handler: (payload: unknown) => void) => {
      api.listeners.set(event, handler);
      return () => api.listeners.delete(event);
    },
  ),
}));

describe("快速面板", () => {
  beforeEach(() => {
    api.tauri = false;
    api.listeners.clear();
    api.listActivities.mockReset();
    api.listActivities.mockResolvedValue([]);
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
  });

  it("显示截图入口和搜索框", () => {
    render(<QuickPanel />);

    expect(
      screen.getByRole("button", { name: "区域截图" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "搜索历史" })).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("搜索标题、来源或文字"),
    ).toBeInTheDocument();
  });

  it("截图失败时使用右下角提示", async () => {
    render(<QuickPanel />);

    fireEvent.click(screen.getByRole("button", { name: "区域截图" }));

    expect(await screen.findByText("操作未完成")).toBeInTheDocument();
    expect(
      screen.getByText(/截图失败：.*请在柯基盒桌面应用中使用截图功能/),
    ).toBeInTheDocument();
  });

  it("后台刷新使用最新搜索词，隐藏时不查询数据库", async () => {
    api.tauri = true;
    render(<QuickPanel />);

    await waitFor(() =>
      expect(api.listActivities).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 8 }),
      ),
    );
    await waitFor(() => expect(api.listeners.size).toBe(3));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索历史" }), {
      target: { value: "corgi" },
    });
    await waitFor(() =>
      expect(api.listActivities).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: "corgi", limit: 8 }),
      ),
    );

    api.listeners.get("capture-completed")?.({});
    await waitFor(() =>
      expect(api.listActivities).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: "corgi", limit: 8 }),
      ),
    );

    const callsBeforeHide = api.listActivities.mock.calls.length;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    api.listeners.get("clipboard-updated")?.({});
    await Promise.resolve();
    expect(api.listActivities).toHaveBeenCalledTimes(callsBeforeHide);
  });
});
