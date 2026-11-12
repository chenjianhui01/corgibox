import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityView } from "./ActivityView";

const api = vi.hoisted(() => ({
  listActivityPage: vi.fn(),
  confirmAction: vi.fn(),
  deleteActivity: vi.fn(),
  deleteActivities: vi.fn(),
}));

vi.mock("../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri")>();
  return {
    ...actual,
    listActivityPage: api.listActivityPage,
    confirmAction: api.confirmAction,
    deleteActivity: api.deleteActivity,
    deleteActivities: api.deleteActivities,
  };
});

const activity = {
  id: "capture-1",
  kind: "capture" as const,
  title: "区域截图",
  createdAt: "2026-11-11T09:00:00Z",
  favorite: false,
  pinned: false,
  mode: "region" as const,
  width: 640,
  height: 360,
  text: null,
  path: "/tmp/capture-1.png",
  previewPath: null,
  previewDataUrl:
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
  sourceAppName: "Safari",
  sourceAppBundleId: "com.apple.Safari",
  sourceAppIconPath: null,
};

const secondActivity = {
  ...activity,
  id: "capture-2",
  title: "窗口截图",
  mode: "window" as const,
  createdAt: "2026-11-11T09:01:00Z",
};

describe("活动记录删除确认", () => {
  beforeEach(() => {
    api.listActivityPage.mockResolvedValue({ items: [activity], total: 1 });
    api.confirmAction.mockReset();
    api.deleteActivity.mockReset();
    api.deleteActivity.mockResolvedValue(undefined);
    api.deleteActivities.mockReset();
    api.deleteActivities.mockResolvedValue(1);
  });

  it("取消确认时不会删除记录，确认后才会调用删除", async () => {
    api.confirmAction.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<ActivityView title="截图" kind="capture" />);

    const deleteButton = await screen.findByRole("button", {
      name: "删除记录",
    });
    expect(screen.queryByLabelText("最近截图")).not.toBeInTheDocument();
    expect(screen.queryByText("截图已就绪")).not.toBeInTheDocument();
    fireEvent.click(deleteButton);

    await waitFor(() => expect(api.confirmAction).toHaveBeenCalledTimes(1));
    expect(api.deleteActivity).not.toHaveBeenCalled();

    fireEvent.click(deleteButton);

    await waitFor(() =>
      expect(api.deleteActivity).toHaveBeenCalledWith("capture-1"),
    );
  });

  it("时间筛选和分页会传递正确的查询参数", async () => {
    api.listActivityPage.mockResolvedValue({ items: [activity], total: 45 });
    render(<ActivityView title="截图" kind="capture" />);

    await waitFor(() =>
      expect(api.listActivityPage).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 20, offset: 0 }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() =>
      expect(api.listActivityPage).toHaveBeenLastCalledWith(
        expect.objectContaining({ limit: 20, offset: 20 }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "近 7 天" }));
    await waitFor(() =>
      expect(api.listActivityPage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          offset: 0,
          startAt: expect.any(String),
          endAt: expect.any(String),
        }),
      ),
    );
  });

  it("可以进入多选模式并批量删除记录", async () => {
    api.confirmAction.mockResolvedValue(true);
    render(<ActivityView title="截图" kind="capture" />);

    fireEvent.click(await screen.findByRole("button", { name: "批量选择" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择区域截图" }));
    fireEvent.click(screen.getByRole("button", { name: "删除选中" }));

    await waitFor(() =>
      expect(api.deleteActivities).toHaveBeenCalledWith(["capture-1"]),
    );
    expect(api.confirmAction).toHaveBeenCalledWith(
      "确认删除选中的 1 条记录？",
      "批量删除记录",
    );
  });

  it("可以全选本页并一次删除当前页记录", async () => {
    api.listActivityPage.mockResolvedValue({
      items: [activity, secondActivity],
      total: 2,
    });
    api.confirmAction.mockResolvedValue(true);
    api.deleteActivities.mockResolvedValue(2);
    render(<ActivityView title="截图" kind="capture" />);

    fireEvent.click(await screen.findByRole("button", { name: "批量选择" }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: /全选本页/ }),
    );
    expect(screen.getByText("已选 2 条")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除选中" }));

    await waitFor(() =>
      expect(api.deleteActivities).toHaveBeenCalledWith([
        "capture-1",
        "capture-2",
      ]),
    );
    expect(api.confirmAction).toHaveBeenCalledWith(
      "确认删除选中的 2 条记录？",
      "批量删除记录",
    );
  });

  it("切换筛选条件会退出多选并清空选中项", async () => {
    render(<ActivityView title="截图" kind="capture" />);

    fireEvent.click(await screen.findByRole("button", { name: "批量选择" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择区域截图" }));
    fireEvent.click(screen.getByRole("button", { name: "近 7 天" }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "批量选择" }),
      ).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("checkbox", { name: "选择区域截图" }),
    ).not.toBeInTheDocument();
  });
});
