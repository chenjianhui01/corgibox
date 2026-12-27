import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityView } from "./ActivityView";

const events = vi.hoisted(() => new Map<string, (id: string) => void>());
vi.mock("../lib/useAppEvent", () => ({
  useAppEvent: (name: string, handler: (id: string) => void) =>
    events.set(name, handler),
}));
const api = vi.hoisted(() => ({
  activitySources: vi.fn(),
  copyClipboardSelection: vi.fn(),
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
    activitySources: api.activitySources,
    copyClipboardSelection: api.copyClipboardSelection,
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
    api.listActivityPage
      .mockClear()
      .mockResolvedValue({ items: [activity], total: 1 });
    api.activitySources.mockReset().mockResolvedValue(["Safari"]);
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

  it("分区切换后恢复搜索和分组折叠状态", async () => {
    const positions = new Map();
    const first = render(<ActivityView positions={positions} />);
    fireEvent.change(screen.getByPlaceholderText("搜索历史"), {
      target: { value: "截图" },
    });
    await waitFor(() =>
      expect(api.listActivityPage).toHaveBeenCalledWith(
        expect.objectContaining({ query: "截图" }),
      ),
    );
    const group = () => document.querySelector(".day-group button")!;
    await waitFor(() =>
      expect(group()).toHaveAttribute("aria-expanded", "true"),
    );
    fireEvent.click(group());
    expect(document.querySelector(".activity-main")).toBeNull();
    first.unmount();
    render(<ActivityView positions={positions} />);
    expect(screen.getByPlaceholderText("搜索历史")).toHaveValue("截图");
    await waitFor(() =>
      expect(group()).toHaveAttribute("aria-expanded", "false"),
    );
    fireEvent.click(group());
    expect(document.querySelector(".activity-main")).not.toBeNull();
  });
  it.each([
    [undefined, "还没有活动记录", true],
    ["capture", "还没有截图", true],
    ["clipboard", "还没有剪贴板记录", false],
  ] as const)("空列表显示对应引导 %s", async (kind, heading, showCapture) => {
    api.listActivityPage.mockResolvedValue({ items: [], total: 0 });
    api.activitySources.mockResolvedValue([]);
    render(<ActivityView kind={kind} />);
    expect(await screen.findByText(heading)).toBeVisible();
    expect(Boolean(screen.queryByText("开始截图"))).toBe(showCapture);
    expect(
      within(screen.getByLabelText("来源应用")).getAllByRole("option"),
    ).toHaveLength(1);
  });

  it("收藏为空时引导收藏和浏览全部，筛选无结果时保留全历史来源", async () => {
    const browse = vi.fn();
    api.activitySources.mockResolvedValue(["Notes", "Safari", ""]);
    api.listActivityPage.mockResolvedValue({ items: [], total: 0 });
    render(<ActivityView title="收藏" favoritesOnly onBrowseAll={browse} />);
    expect(await screen.findByText("还没有收藏")).toBeVisible();
    expect(screen.getByText(/爱心图标/)).toBeVisible();
    expect(screen.queryByText("开始截图")).toBeNull();
    const source = screen.getByLabelText("来源应用");
    expect(source).toHaveValue("");
    fireEvent.change(source, { target: { value: "@Safari" } });
    expect(await screen.findByText("没有符合条件的记录")).toBeVisible();
    expect(
      within(source)
        .getAllByRole("option")
        .map((el) => el.textContent),
    ).toEqual(["全部来源", "Notes", "Safari", "未知来源"]);
    expect(screen.queryByText("浏览全部记录")).toBeNull();
    fireEvent.click(screen.getByText("清除筛选"));
    expect(source).toHaveValue("");
    fireEvent.click(await screen.findByText("浏览全部记录"));
    expect(browse).toHaveBeenCalledTimes(1);
  });

  it("跨分区同步新增来源，删除所选应用的最后一条后恢复全部来源", async () => {
    render(<ActivityView kind="capture" />);
    const source = screen.getByLabelText("来源应用");
    await screen.findByRole("option", { name: "Safari" });
    expect(screen.queryByText("未知来源")).toBeNull();
    api.activitySources.mockResolvedValue(["Notes", "Safari"]);
    act(() => events.get("clipboard-updated")!("new"));
    await screen.findByRole("option", { name: "Notes" });
    expect(api.listActivityPage).toHaveBeenCalledTimes(1);
    fireEvent.change(source, { target: { value: "@Safari" } });
    await waitFor(() =>
      expect(api.listActivityPage).toHaveBeenLastCalledWith(
        expect.objectContaining({ sourceApp: "Safari" }),
      ),
    );
    api.confirmAction.mockResolvedValue(true);
    api.activitySources.mockResolvedValue(["Notes"]);
    api.listActivityPage.mockResolvedValue({ items: [], total: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "删除记录" }));
    await waitFor(() => expect(source).toHaveValue(""));
    expect(within(source).queryByText("Safari")).toBeNull();
    expect(within(source).getByText("Notes")).toBeInTheDocument();
    expect(await screen.findByText("还没有截图")).toBeVisible();
  });

  it("历史读取失败显示重试入口，复制失败显示具体原因", async () => {
    api.listActivityPage.mockRejectedValueOnce("数据库忙");
    api.copyActivity.mockRejectedValueOnce("系统剪贴板忙");
    render(<ActivityView />);
    expect(await screen.findByRole("alert")).toHaveTextContent("数据库忙");
    fireEvent.click(screen.getByText("重试"));
    fireEvent.click(await screen.findByLabelText("复制内容"));
    expect(await screen.findByText(/复制失败：系统剪贴板忙/)).toBeVisible();
  });
  it("类型和来源可组合筛选，并可清除", async () => {
    render(<ActivityView />);
    await screen.findByRole("option", { name: "Safari" });
    fireEvent.change(screen.getByLabelText("来源应用"), {
      target: { value: "@Safari" },
    });
    fireEvent.change(screen.getByLabelText("内容类型"), {
      target: { value: "text" },
    });
    await waitFor(() =>
      expect(api.listActivityPage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          sourceApp: "Safari",
          contentType: "text",
          offset: 0,
        }),
      ),
    );
    fireEvent.click(screen.getByLabelText("清除筛选"));
    await waitFor(() =>
      expect(api.listActivityPage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          sourceApp: undefined,
          contentType: undefined,
        }),
      ),
    );
  });
  it("合并连续刷新并按后端顺序复用原记录", async () => {
    render(<ActivityView />);
    await screen.findByText("区域截图");
    api.listActivityPage.mockResolvedValue({
      items: [clipboardActivity],
      order: [clipboardActivity.id, activity.id],
      total: 2,
    });
    act(() => {
      events.get("clipboard-updated")!(clipboardActivity.id);
      events.get("clipboard-updated")!(clipboardActivity.id);
    });
    await screen.findByText("剪贴板文本");
    expect(api.listActivityPage).toHaveBeenCalledTimes(2);
    expect(api.listActivityPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ retainedIds: [activity.id] }),
    );
    expect(screen.getByText("区域截图")).toBeVisible();
  });
  it("刷新过程中到达的新事件不会被旧响应清除", async () => {
    const initial = {
      items: [activity, secondActivity, clipboardActivity],
      total: 3,
    };
    let resolve!: (page: typeof initial) => void;
    api.listActivityPage
      .mockResolvedValueOnce(initial)
      .mockImplementationOnce(
        () =>
          new Promise<typeof initial>((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValueOnce(initial);
    render(<ActivityView />);
    await screen.findByText("区域截图");
    act(() => events.get("capture-completed")!(activity.id));
    await waitFor(() => expect(api.listActivityPage).toHaveBeenCalledTimes(2));
    await act(async () => {
      events.get("clipboard-updated")!(clipboardActivity.id);
      resolve(initial);
    });
    await waitFor(() => expect(api.listActivityPage).toHaveBeenCalledTimes(3));
    expect(api.listActivityPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ retainedIds: [secondActivity.id] }),
    );
  });
  it("主预览可跨页前进和后退", async () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({
      ...clipboardActivity,
      id: "row" + i,
    }));
    api.listActivityPage.mockImplementation(async ({ offset, limit }) => ({
      items: rows.slice(offset, offset + limit),
      total: 21,
    }));
    api.getClipboardPreview.mockImplementation(async (id) => ({
      ...clipboardActivity,
      contentType: "text",
      id,
      text: id,
    }));
    render(<ActivityView />);
    fireEvent.click((await screen.findAllByLabelText("预览剪贴板内容"))[19]);
    await screen.findByDisplayValue("row19");
    fireEvent.click(screen.getByLabelText("下一条"));
    await screen.findByDisplayValue("row20");
    fireEvent.click(screen.getByLabelText("上一条"));
    await screen.findByDisplayValue("row19");
  });
  it("主预览支持选中复制和左右切换", async () => {
    api.listActivityPage.mockResolvedValue({
      items: [clipboardActivity, { ...clipboardActivity, id: "second" }],
      total: 2,
    });
    api.getClipboardPreview.mockImplementation(async (id) => ({
      ...clipboardActivity,
      contentType: "text",
      id,
      text: id === "second" ? "第二条" : "第一条",
    }));
    render(<ActivityView />);
    fireEvent.click((await screen.findAllByLabelText("预览剪贴板内容"))[0]);
    const field =
      await screen.findByDisplayValue<HTMLTextAreaElement>("第一条");
    field.setSelectionRange(0, 2);
    fireEvent.select(field);
    fireEvent.click(screen.getByText("复制选中"));
    await waitFor(() =>
      expect(api.copyClipboardSelection).toHaveBeenCalledWith("第一"),
    );
    fireEvent.click(screen.getByLabelText("下一条"));
    await screen.findByDisplayValue("第二条");
    expect(screen.getByText("复制选中")).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowLeft" });
    await screen.findByDisplayValue("第一条");
  });

  afterEach(() => {
    localStorage.removeItem("grid-density");
    localStorage.removeItem("layout-all");
  });

  it("网格切换三档密度，重新进入沿用上次的选择", async () => {
    localStorage.setItem("layout-all", "grid");
    const view = render(<ActivityView />);
    const control = await screen.findByLabelText("网格密度");
    await waitFor(() =>
      expect(view.container.querySelector(".activity-list.grid")).toBeTruthy(),
    );
    for (const value of ["large", "regular", "compact"]) {
      fireEvent.change(control, { target: { value } });
      expect(
        view.container.querySelector(".activity-list.grid"),
      ).toHaveAttribute("data-density", value);
      expect(localStorage.getItem("grid-density")).toBe(value);
    }
    view.unmount();
    render(<ActivityView />);
    expect(await screen.findByLabelText("网格密度")).toHaveValue("compact");
  });

  describe("网格文本缩略图", () => {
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
