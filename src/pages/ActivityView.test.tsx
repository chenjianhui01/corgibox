import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityView } from "./ActivityView";

const api = vi.hoisted(() => ({
  listActivityPage: vi.fn(),
  confirmAction: vi.fn(),
  copyActivity: vi.fn(),
  deleteActivity: vi.fn(),
  deleteActivities: vi.fn(),
  getClipboardPreview: vi.fn(),
  ocrRecognizeCapture: vi.fn(),
}));

vi.mock("../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri")>();
  return {
    ...actual,
    listActivityPage: api.listActivityPage,
    confirmAction: api.confirmAction,
    copyActivity: api.copyActivity,
    deleteActivity: api.deleteActivity,
    deleteActivities: api.deleteActivities,
    getClipboardPreview: api.getClipboardPreview,
    ocrRecognizeCapture: api.ocrRecognizeCapture,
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

const clipboardActivity = {
  ...activity,
  id: "clipboard-1",
  kind: "clipboard" as const,
  title: "剪贴板文本",
  text: "列表中的摘要",
  path: null,
  previewPath: null,
  previewDataUrl: null,
};

describe("活动记录", () => {
  beforeEach(() => {
    api.listActivityPage.mockResolvedValue({ items: [activity], total: 1 });
    api.confirmAction.mockReset();
    api.copyActivity.mockReset();
    api.copyActivity.mockResolvedValue(undefined);
    api.deleteActivity.mockReset();
    api.deleteActivity.mockResolvedValue(undefined);
    api.deleteActivities.mockReset();
    api.deleteActivities.mockResolvedValue(1);
    api.getClipboardPreview.mockReset();
    api.ocrRecognizeCapture.mockReset();
    api.ocrRecognizeCapture.mockResolvedValue({});
  });

  describe("网格文本缩略图", () => {
    afterEach(() => localStorage.removeItem("layout-all"));

    it("仅为文本记录展示缩略内容，切换回列表仍保留摘要", async () => {
      const pending = {
        ...activity,
        id: "pending",
        path: null,
        matchPreview: "不应展示的 OCR",
      };
      const multiline = "第一行\n  第二行\n\t第三行 <b>原文</b>";
      api.listActivityPage.mockResolvedValue({
        items: [
          clipboardActivity,
          { ...clipboardActivity, id: "multi", text: multiline },
          activity,
          pending,
        ],
        total: 4,
      });
      const { container } = render(<ActivityView />);
      await screen.findByText("Safari · 列表中的摘要");
      fireEvent.click(screen.getByRole("button", { name: "网格视图" }));
      const thumbs = container.querySelectorAll(".text-thumbnail");
      expect(thumbs).toHaveLength(2);
      expect(thumbs[0]).toHaveClass("short");
      expect(thumbs[0]).toHaveTextContent("列表中的摘要");
      expect(thumbs[1]).not.toHaveClass("short");
      expect(thumbs[1].textContent).toBe(multiline);
      expect(thumbs[1].querySelector("b")).toBeNull();
      expect(
        container.querySelector(".activity-copy > span"),
      ).toHaveTextContent(/^Safari$/);
      expect(container.querySelectorAll(".activity-thumb img")).toHaveLength(1);
      expect(screen.queryByText(/不应展示的 OCR/)).toBeNull();
      expect(api.getClipboardPreview).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "列表视图" }));
      expect(container.querySelector(".text-thumbnail")).toBeNull();
      expect(screen.getByText("Safari · 列表中的摘要")).toBeInTheDocument();
    });

    it("正文命中时显示附近片段，纯来源命中只高亮应用名", async () => {
      localStorage.setItem("layout-all", "grid");
      api.listActivityPage.mockImplementation(async ({ query }) => ({
        items: [
          {
            ...clipboardActivity,
            text: "原文".repeat(60),
            matchPreview:
              query === "Safari 目标" ? "a\nb\nc\nd\ne\nf\n目标段落" : null,
            previewTruncated: true,
          },
        ],
        total: 1,
      }));
      const { container } = render(<ActivityView />);
      const input = screen.getByRole("searchbox");
      fireEvent.change(input, { target: { value: "Safari 目标" } });
      await waitFor(() =>
        expect(
          container.querySelector(".text-thumbnail mark"),
        ).toHaveTextContent("目标"),
      );
      expect(container.querySelector(".text-thumbnail")).toHaveTextContent(
        "…f 目标段落…",
      );
      expect(container.querySelector(".activity-copy mark")).toHaveTextContent(
        "Safari",
      );
      fireEvent.change(input, { target: { value: "Safari" } });
      await waitFor(() =>
        expect(container.querySelector(".text-thumbnail")).toHaveTextContent(
          "原文",
        ),
      );
      expect(container.querySelector(".text-thumbnail mark")).toBeNull();
      expect(container.querySelector(".activity-copy mark")).toHaveTextContent(
        "Safari",
      );
      expect(api.getClipboardPreview).not.toHaveBeenCalled();
    });

    it("缩略图点击和快捷键按记录 ID 操作，批量选择不会误复制", async () => {
      localStorage.setItem("layout-all", "grid");
      api.listActivityPage.mockResolvedValue({
        items: [clipboardActivity],
        total: 1,
      });
      api.getClipboardPreview.mockResolvedValue({
        ...clipboardActivity,
        contentType: "text",
        text: "完整内容",
      });
      render(<ActivityView />);
      const text = await screen.findByText("列表中的摘要");
      const card = text.closest("button")!;
      fireEvent.click(text);
      fireEvent.keyDown(card, { key: "c", metaKey: true });
      expect(api.copyActivity).toHaveBeenCalledTimes(2);
      expect(api.copyActivity).toHaveBeenCalledWith(clipboardActivity.id);
      expect(api.getClipboardPreview).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "批量选择" }));
      fireEvent.click(text);
      expect(
        screen.getByRole("checkbox", { name: "选择剪贴板文本" }),
      ).toBeChecked();
      expect(api.copyActivity).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole("button", { name: "退出多选" }));
      fireEvent.keyDown(card, { key: " " });
      expect(await screen.findByRole("dialog")).toHaveTextContent("完整内容");
      expect(api.getClipboardPreview).toHaveBeenCalledWith(
        clipboardActivity.id,
      );
    });
  });

  it("取消确认时不会删除记录，确认后才会调用删除", async () => {
    api.confirmAction.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<ActivityView title="截图" kind="capture" />);

    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    const deleteButton = await screen.findByRole("button", {
      name: "删除记录",
    });
    expect(screen.queryByLabelText("最近截图")).not.toBeInTheDocument();
    expect(screen.queryByText("截图已就绪")).not.toBeInTheDocument();
    fireEvent.click(deleteButton);

    await waitFor(() => expect(api.confirmAction).toHaveBeenCalledTimes(1));
    expect(api.deleteActivity).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "删除记录" }));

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

    fireEvent.click(screen.getByRole("button", { name: "时间筛选" }));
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

  it("调整每页条数后回到第一页，并在重新打开时保留选择", async () => {
    api.listActivityPage.mockResolvedValue({ items: [activity], total: 245 });
    const { unmount } = render(<ActivityView />);
    try {
      fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
      const size = screen.getByRole("combobox", { name: "每页记录数" });
      expect(
        within(size)
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual(["20 条", "50 条", "100 条"]);
      fireEvent.change(size, { target: { value: "100" } });
      await waitFor(() =>
        expect(api.listActivityPage).toHaveBeenLastCalledWith(
          expect.objectContaining({ limit: 100, offset: 0 }),
        ),
      );
      unmount();
      render(<ActivityView />);
      expect(
        await screen.findByRole("combobox", { name: "每页记录数" }),
      ).toHaveValue("100");
    } finally {
      localStorage.removeItem("page-size");
    }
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
    fireEvent.click(screen.getByRole("checkbox", { name: /全选本页/ }));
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
    fireEvent.click(screen.getByRole("button", { name: "时间筛选" }));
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

  it("可以预览完整剪贴板文本并关闭弹层", async () => {
    const fullText = "第一行\n第二行：完整的剪贴板文本";
    api.listActivityPage.mockResolvedValue({
      items: [clipboardActivity],
      total: 1,
    });
    api.getClipboardPreview.mockResolvedValue({
      id: "clipboard-1",
      contentType: "text",
      text: fullText,
      imagePath: null,
      width: null,
      height: null,
      createdAt: "2026-11-11T09:00:00Z",
      sourceAppName: "Safari",
    });
    render(<ActivityView title="剪贴板" kind="clipboard" />);

    fireEvent.click(
      await screen.findByRole("button", { name: "预览剪贴板内容" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "剪贴板文本",
    });
    expect(api.getClipboardPreview).toHaveBeenCalledWith("clipboard-1");
    expect(dialog).toHaveTextContent("第一行");
    expect(dialog).toHaveTextContent("第二行：完整的剪贴板文本");
    expect(
      Array.from(
        dialog.querySelectorAll<HTMLElement>(".clipboard-preview-line-number"),
      ).map((item) => item.textContent),
    ).toEqual(["1", "2"]);

    fireEvent.click(within(dialog).getByRole("button", { name: "复制内容" }));
    await waitFor(() =>
      expect(api.copyActivity).toHaveBeenCalledWith("clipboard-1"),
    );
    expect(
      within(dialog).getByRole("button", { name: "已复制" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("普通复制成功不显示弹框提示", async () => {
    api.listActivityPage.mockResolvedValue({
      items: [clipboardActivity],
      total: 1,
    });
    render(<ActivityView title="剪贴板" kind="clipboard" />);

    fireEvent.click(await screen.findByRole("button", { name: "复制内容" }));

    await waitFor(() =>
      expect(api.copyActivity).toHaveBeenCalledWith("clipboard-1"),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("OCR 失败时保留失败弹框提示", async () => {
    api.ocrRecognizeCapture.mockRejectedValueOnce(new Error("识别服务超时"));
    render(<ActivityView title="截图" kind="capture" />);

    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "识别截图文字" }),
    );

    expect(await screen.findByRole("status")).toHaveTextContent("OCR 失败");
  });

  it("截图未完成渲染时不允许预览原图", async () => {
    api.listActivityPage.mockResolvedValue({
      items: [{ ...activity, path: null }],
      total: 1,
    });
    render(<ActivityView kind="capture" />);
    fireEvent.click(await screen.findByRole("button", { name: "预览截图" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent("暂时无法预览");
  });
});
