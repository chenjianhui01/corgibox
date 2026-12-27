import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QuickPanel } from "./QuickPanel";

const events = vi.hoisted(() => new Map<string, () => void>());
vi.mock("../lib/useAppEvent", () => ({
  useAppEvent: (name: string, handler: () => void) => events.set(name, handler),
}));
const api = vi.hoisted(() => ({
  cancelTranslation: vi.fn().mockResolvedValue(true),
  mergePreview: vi.fn().mockResolvedValue([
    ["一号", false],
    ["二号", false],
  ]),
  activitySources: vi.fn().mockResolvedValue(["Safari"]),
  copyMergedText: vi.fn(),
  getTranslationModelConfig: vi.fn().mockResolvedValue({
    baseUrl: "https://example.org",
    model: "demo",
    apiKeyConfigured: true,
  }),
  showWindow: vi.fn(),
  clipboardTranslate: vi.fn().mockResolvedValue("翻译结果"),
  listActivities: vi.fn(),
  copyActivity: vi.fn(),
  pastePrevious: vi.fn(),
  openScreenCaptureSettings: vi.fn(),
  copyClipboardSelection: vi.fn(),
  getClipboardPreview: vi.fn(),
  close: vi.fn(),
}));
vi.mock("../lib/tauri", () => api);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: api.mergePreview,
  convertFileSrc: (path: string) => path,
}));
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
  it("后台插入后按 ID 保留选中项，预览期间的更新在返回后合并", async () => {
    render(<QuickPanel />);
    await screen.findByText("二号");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "ArrowDown" });
    const rows = ["3", "1", "2"].map((id) => ({
      id,
      text: "记录" + id,
      createdAt: "2026-12-12",
    }));
    api.listActivities.mockResolvedValue(rows);
    act(() => events.get("clipboard-updated")!());
    expect(
      (await screen.findByText("记录2")).closest("button"),
    ).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByLabelText("预览第 3 条"));
    await screen.findByDisplayValue("二号完整内容");
    api.listActivities.mockResolvedValue(rows.slice(1));
    act(() => events.get("clipboard-updated")!());
    expect(api.listActivities).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByText("返回列表"));
    await waitFor(() => expect(screen.queryByText("记录3")).toBeNull());
    expect(screen.getByText("记录2").closest("button")).toHaveAttribute(
      "aria-current",
      "true",
    );
  });
  it("按页向后端请求大文本，翻页后行号、统计和复制指向原记录", async () => {
    const meta = {
      id: "1",
      contentType: "text",
      pageCount: 2,
      lines: 2001,
      characters: 12000,
    };
    api.getClipboardPreview
      .mockResolvedValueOnce({ ...meta, page: 0, text: "开头\n", firstLine: 1 })
      .mockResolvedValueOnce({
        ...meta,
        page: 1,
        text: "结尾",
        firstLine: 2001,
      });
    render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 1 条"));
    await screen.findByDisplayValue("开头");
    expect(api.getClipboardPreview).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("下一页"));
    await screen.findByDisplayValue("结尾");
    expect(api.getClipboardPreview).toHaveBeenLastCalledWith("1", 1);
    expect(screen.getByText("2001")).toBeInTheDocument();
    expect(screen.getByText("12,000 个字符 · 2,001 行")).toBeVisible();
    fireEvent.click(screen.getByText("复制全部"));
    expect(api.copyActivity).toHaveBeenCalledWith("1");
  });

  it("高亮命中摘要、来源和特殊字符，点击结果按原 ID 复制", async () => {
    api.listActivities.mockResolvedValue([
      {
        id: "hit",
        createdAt: "2026-12-12",
        text: "开头",
        matchPreview: "今天的会议纪要 [A+B]",
        sourceAppName: "Safari",
      },
    ]);
    render(<QuickPanel />);
    fireEvent.change(screen.getByLabelText("搜索剪贴板"), {
      target: { value: "会议 [a+b] safari" },
    });
    const hit = await screen.findByText("会议", { selector: "mark" });
    expect(screen.getByText("[A+B]", { selector: "mark" })).toBeVisible();
    expect(screen.getByText("Safari", { selector: "mark" })).toBeVisible();
    fireEvent.click(hit);
    expect(api.copyActivity).toHaveBeenCalledExactlyOnceWith("hit");
  });

  it("十万行预览限制行号节点，跨块选中后翻页清空选区，复制全部仍按原记录读取", async () => {
    const text = Array.from(
      { length: 100000 },
      (_, i) => "第" + (i + 1) + "行",
    ).join("\n");
    api.getClipboardPreview.mockResolvedValue({ contentType: "text", text });
    const { container } = render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 1 条"));
    const field =
      await screen.findByLabelText<HTMLTextAreaElement>("剪贴板文本");
    expect(field.value.split("\n")).toHaveLength(2000);
    expect(
      container.querySelectorAll(".quick-line-numbers span").length,
    ).toBeLessThan(400);
    field.setSelectionRange(0, field.value.indexOf("第200行"));
    fireEvent.select(field);
    expect(screen.getByText("复制选中")).toBeEnabled();
    fireEvent.change(screen.getByLabelText("预览页码"), {
      target: { value: "49" },
    });
    expect(screen.getByText("复制选中")).toBeDisabled();
    expect(
      screen
        .getByLabelText<HTMLTextAreaElement>("剪贴板文本")
        .value.endsWith("第100000行"),
    ).toBe(true);
    fireEvent.click(screen.getByText("复制全部"));
    expect(api.copyActivity).toHaveBeenCalledExactlyOnceWith("1");
  });

  it("超长单行分段不拆开表情，选择部分内容时不含页码和行号", async () => {
    const content = "a".repeat(98303) + "🐶End";
    api.getClipboardPreview.mockResolvedValue({
      contentType: "text",
      text: content,
    });
    render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 1 条"));
    const field =
      await screen.findByLabelText<HTMLTextAreaElement>("剪贴板文本");
    expect(field.value.endsWith("🐶")).toBe(true);
    fireEvent.click(screen.getByText("下一页"));
    const last = screen.getByLabelText<HTMLTextAreaElement>("剪贴板文本");
    expect(last.value).toBe("End");
    last.setSelectionRange(0, 2);
    fireEvent.select(last);
    fireEvent.click(screen.getByText("复制选中"));
    expect(api.copyClipboardSelection).toHaveBeenCalledExactlyOnceWith("En");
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
  it.each(["单击记录", "行内复制"])(
    "%s 直接复制目标记录，仅触发一次",
    async (action) => {
      render(<QuickPanel />);
      const second = await screen.findByText("二号");
      fireEvent.click(
        action === "单击记录" ? second : screen.getByLabelText("复制第 2 条"),
      );
      expect(api.copyActivity).toHaveBeenCalledExactlyOnceWith("2");
      expect(api.getClipboardPreview).not.toHaveBeenCalled();
      await waitFor(() => expect(api.close).toHaveBeenCalledOnce());
    },
  );

  it("鼠标与上下键同步选择，底部复制当前项", async () => {
    render(<QuickPanel />);
    const second = await screen.findByText("二号");
    const field = screen.getByLabelText("搜索剪贴板");
    fireEvent.mouseMove(second);
    expect(field).toHaveAttribute("aria-activedescendant", "clip-1");
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(field).toHaveAttribute("aria-activedescendant", "clip-0");
    fireEvent.mouseMove(second);
    fireEvent.click(screen.getByRole("button", { name: /^复制 .*↵/ }));
    expect(api.copyActivity).toHaveBeenCalledExactlyOnceWith("2");
  });

  it("行内预览按需读取完整文本，复制全部忽略局部选区", async () => {
    render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 2 条"));
    expect(api.getClipboardPreview).toHaveBeenCalledExactlyOnceWith("2");
    const text =
      await screen.findByLabelText<HTMLTextAreaElement>("剪贴板文本");
    expect(text).toHaveValue("二号完整内容");
    expect(api.copyActivity).not.toHaveBeenCalled();
    expect(api.close).not.toHaveBeenCalled();
    text.setSelectionRange(1, 3);
    fireEvent.select(text);
    fireEvent.click(screen.getByText("复制全部"));
    expect(api.copyActivity).toHaveBeenCalledExactlyOnceWith("2");
    expect(api.copyClipboardSelection).not.toHaveBeenCalled();
  });

  it("统计完整文本的字符和行数，选区按换行和 emoji 正确截取，失败后可重试", async () => {
    api.getClipboardPreview.mockResolvedValue({
      contentType: "text",
      text: "中🐶\r\n ABC\r尾",
    });
    api.copyClipboardSelection.mockRejectedValueOnce(new Error("剪贴板忙"));
    render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 1 条"));
    const text =
      await screen.findByLabelText<HTMLTextAreaElement>("剪贴板文本");
    expect(screen.getByText("9 个字符 · 3 行")).toBeVisible();
    const copy = screen.getByText("复制选中");
    expect(copy).toBeDisabled();
    text.setSelectionRange(1, 6);
    fireEvent.select(text);
    expect(copy).toBeEnabled();
    fireEvent.click(copy);
    expect(await screen.findByRole("alert")).toHaveTextContent("剪贴板忙");
    expect(api.close).not.toHaveBeenCalled();
    fireEvent.click(copy);
    await waitFor(() => expect(api.close).toHaveBeenCalledOnce());
    expect(api.copyClipboardSelection).toHaveBeenCalledWith("🐶\n A");
    expect(api.copyActivity).not.toHaveBeenCalled();
  });

  it("按原文换行编号，保留空行和末尾换行，滚动时同步行号", async () => {
    const long = "折行文字".repeat(75);
    api.getClipboardPreview.mockResolvedValue({
      contentType: "text",
      text: long + "\r\n\r\n尾行\n",
    });
    render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 1 条"));
    const field =
      await screen.findByLabelText<HTMLTextAreaElement>("剪贴板文本");
    const numbers = field.previousElementSibling!;
    expect(numbers).toHaveAttribute("aria-hidden", "true");
    expect(Array.from(numbers.children, (row) => row.textContent)).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
    expect(field.value).toBe(long + "\n\n尾行\n");
    fireEvent.scroll(field, { target: { scrollTop: 125 } });
    expect(numbers.scrollTop).toBe(125);
    field.setSelectionRange(long.length - 2, field.value.length);
    fireEvent.select(field);
    fireEvent.click(screen.getByText("复制选中"));
    expect(api.copyClipboardSelection).toHaveBeenCalledExactlyOnceWith(
      "文字\n\n尾行\n",
    );
  });

  it("切换记录时行号与滚动位置一起重置", async () => {
    api.getClipboardPreview.mockResolvedValueOnce({
      contentType: "text",
      text: "行\n".repeat(100),
    });
    render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 1 条"));
    const field = await screen.findByLabelText("剪贴板文本");
    fireEvent.scroll(field, { target: { scrollTop: 520 } });
    expect(field.previousElementSibling?.lastChild).toHaveTextContent("101");
    fireEvent.click(screen.getByLabelText("下一条"));
    const next = await screen.findByDisplayValue("二号完整内容");
    expect(next.previousElementSibling?.textContent).toBe("1");
    expect(next.previousElementSibling?.scrollTop).toBe(0);
    expect(next.scrollTop).toBe(0);
  });

  it("上下条切换后保留筛选、滚动位置与最新选中项，支持键盘继续操作", async () => {
    api.getClipboardPreview.mockImplementation(async (id) => ({
      text: "记录" + id,
    }));
    render(<QuickPanel />);
    const search = screen.getByLabelText("搜索剪贴板");
    fireEvent.click(screen.getByText("收藏"));
    fireEvent.change(search, { target: { value: "号" } });
    const first = await screen.findByLabelText("预览第 1 条");
    const list = first.closest("section")!;
    list.scrollTop = 75;
    fireEvent.click(first);
    await screen.findByDisplayValue("记录1");
    expect(screen.getByLabelText("上一条")).toBeDisabled();
    list.scrollTop = 0;
    fireEvent.click(screen.getByLabelText("下一条"));
    await screen.findByDisplayValue("记录2");
    expect(screen.getByLabelText("下一条")).toBeDisabled();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    await screen.findByDisplayValue("记录1");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    await screen.findByDisplayValue("记录2");
    fireEvent.click(screen.getByLabelText("上一条"));
    await screen.findByDisplayValue("记录1");
    fireEvent.click(screen.getByLabelText("下一条"));
    fireEvent.click(screen.getByText("返回列表"));
    expect(list.scrollTop).toBe(75);
    expect(search).toHaveValue("号");
    expect(search).toHaveFocus();
    expect(screen.getByText("收藏")).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(api.copyActivity).toHaveBeenCalledExactlyOnceWith("2");
  });

  it("图片可按窗口适配、滚轮缩放、原始尺寸查看、限制拖动边界及复位", async () => {
    api.getClipboardPreview.mockResolvedValue({
      contentType: "image",
      imagePath: "test.png",
    });
    render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 2 条"));
    const img = await screen.findByAltText("剪贴板图片");
    const area = img.parentElement!;
    Object.defineProperties(img, {
      naturalWidth: { value: 1200 },
      naturalHeight: { value: 800 },
    });
    Object.defineProperties(area, {
      clientWidth: { value: 600 },
      clientHeight: { value: 400 },
    });
    fireEvent.load(img);
    expect(screen.getByText("50%")).toBeVisible();
    fireEvent.wheel(area, { deltaY: -100 });
    expect(screen.getByText("67%")).toBeVisible();
    fireEvent.click(screen.getByText("原始尺寸"));
    expect(screen.getByText("100%")).toBeVisible();
    area.setPointerCapture = vi.fn();
    fireEvent(
      area,
      new MouseEvent("pointerdown", {
        clientX: 100,
        clientY: 100,
        bubbles: true,
      }),
    );
    fireEvent(
      area,
      new MouseEvent("pointermove", {
        clientX: 450,
        clientY: 30,
        bubbles: true,
      }),
    );
    fireEvent.pointerUp(area);
    expect(img.style.transform).toContain("translate(300px, -70px)");
    fireEvent.click(screen.getByText("适应窗口"));
    expect(img.style.transform).toContain("translate(0px, 0px) scale(0.5)");
    fireEvent.click(screen.getByText("复制图片"));
    expect(api.copyActivity).toHaveBeenCalledExactlyOnceWith("2");
  });

  it("切换预览时忽略旧请求，空格返回后 Esc 关闭面板", async () => {
    let resolve!: (preview: { text: string }) => void;
    api.getClipboardPreview.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    render(<QuickPanel />);
    fireEvent.click(await screen.findByLabelText("预览第 1 条"));
    fireEvent.click(screen.getByLabelText("下一条"));
    await screen.findByDisplayValue("二号完整内容");
    await act(async () => resolve({ text: "旧请求" }));
    expect(screen.getByLabelText("剪贴板文本")).toHaveValue("二号完整内容");
    fireEvent.keyDown(document.activeElement!, { key: " " });
    expect(screen.getByLabelText("搜索剪贴板")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(api.close).toHaveBeenCalledOnce();
  });
  it("未配置密钥时从翻译操作进入设置，不显示发送确认、不发送文本", async () => {
    api.getTranslationModelConfig.mockResolvedValueOnce({
      model: "demo",
      baseUrl: "https://example.org",
      apiKeyConfigured: false,
    });
    render(<QuickPanel />);
    fireEvent.contextMenu(await screen.findByText("二号"));
    fireEvent.click(screen.getByText("翻译文本"));
    const setup = await screen.findByText("前往配置");
    await act(async () => {
      fireEvent.click(setup);
    });
    expect(api.showWindow).toHaveBeenCalledWith("translation");
    expect(screen.queryByText("确认翻译")).toBeNull();
    expect(api.clipboardTranslate).not.toHaveBeenCalled();
  });
  it("按查询词打开命中页，仍可回到真正的第一页", async () => {
    api.getClipboardPreview
      .mockResolvedValueOnce({
        id: "1",
        page: 2,
        pageCount: 3,
        search: "一号",
        text: "内容一号",
        firstLine: 4001,
        lines: 4001,
        contentType: "text",
      })
      .mockResolvedValueOnce({
        id: "1",
        page: 0,
        pageCount: 3,
        text: "第一页",
        firstLine: 1,
        contentType: "text",
      });
    render(<QuickPanel />);
    await screen.findByText("一号");
    fireEvent.change(screen.getByLabelText("搜索剪贴板"), {
      target: { value: "一号" },
    });
    await screen.findByText("一号", { selector: "mark" });
    await waitFor(() =>
      expect(screen.getByLabelText("预览第 1 条")).toBeEnabled(),
    );
    fireEvent.click(screen.getByLabelText("预览第 1 条"));
    const area =
      await screen.findByDisplayValue<HTMLTextAreaElement>("内容一号");
    expect(area.selectionStart).toBe(2);
    expect(area.selectionEnd).toBe(4);
    fireEvent.change(screen.getByLabelText("预览页码"), {
      target: { value: "0" },
    });
    expect(await screen.findByDisplayValue("第一页")).toBeVisible();
    expect(api.getClipboardPreview).toHaveBeenCalledWith("1", 0);
  });

  it("编辑后复制只发送改过的内容", async () => {
    render(<QuickPanel />);
    fireEvent.contextMenu(await screen.findByText("二号"));
    fireEvent.click(screen.getByText("编辑后复制"));
    fireEvent.change(await screen.findByLabelText("处理结果"), {
      target: { value: "临时文字" },
    });
    fireEvent.click(screen.getByText("复制结果"));
    await waitFor(() =>
      expect(api.copyClipboardSelection).toHaveBeenCalledWith("临时文字"),
    );
    expect(api.copyActivity).not.toHaveBeenCalled();
  });
  it("合并预览和复制同步采用调整后的顺序", async () => {
    render(<QuickPanel />);
    for (const text of ["一号", "二号"]) {
      fireEvent.contextMenu(await screen.findByText(text));
      fireEvent.click(screen.getByText("加入合并复制"));
    }
    fireEvent.click(screen.getByText("预览排序"));
    const output = screen.getByLabelText("合并结果");
    await waitFor(() => expect(output).toHaveValue("一号\n二号"));
    fireEvent.click(screen.getByLabelText("上移第 2 条"));
    expect(output).toHaveValue("二号\n一号");
    fireEvent.click(screen.getByText("合并复制"));
    await waitFor(() =>
      expect(api.copyMergedText).toHaveBeenCalledWith(["2", "1"], "\n"),
    );
  });
  it("取消翻译后迟到的结果不会覆盖新记录", async () => {
    let resolve!: (text: string) => void;
    api.clipboardTranslate.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    render(<QuickPanel />);
    fireEvent.contextMenu(await screen.findByText("一号"));
    fireEvent.click(screen.getByText("翻译文本"));
    fireEvent.click(await screen.findByText("确认翻译"));
    fireEvent.click(await screen.findByText("取消"));
    expect(api.cancelTranslation).toHaveBeenCalledWith(
      api.clipboardTranslate.mock.calls[0][2],
    );
    fireEvent.contextMenu(screen.getByText("二号"));
    fireEvent.click(screen.getByText("编辑后复制"));
    await screen.findByDisplayValue("二号完整内容");
    await act(async () => resolve("过期结果"));
    expect(screen.queryByDisplayValue("过期结果")).toBeNull();
    expect(screen.getByDisplayValue("二号完整内容")).toBeVisible();
  });
  it("翻译前确认地址，合并复制按选取顺序", async () => {
    render(<QuickPanel />);
    fireEvent.contextMenu(await screen.findByText("二号"));
    fireEvent.click(screen.getByText("翻译文本"));
    await screen.findByText(/example.org/);
    expect(api.clipboardTranslate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("确认翻译"));
    await screen.findByDisplayValue("翻译结果");
    fireEvent.click(screen.getByText("返回"));
    for (const text of ["二号", "一号"]) {
      fireEvent.contextMenu(screen.getByText(text));
      fireEvent.click(screen.getByText("加入合并复制"));
    }
    fireEvent.click(screen.getByText("合并复制 2 条"));
    await waitFor(() => expect(api.close).toHaveBeenCalledOnce());
    expect(api.copyMergedText).toHaveBeenCalledWith(["2", "1"]);
  });
  it("第 81 条用下一页读取，切换来源重置页码", async () => {
    const rows = Array.from({ length: 81 }, (_, i) => ({
      id: String(i),
      text: "内容" + i,
      createdAt: "2026-12-12",
    }));
    api.listActivities
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce(rows.slice(80));
    render(<QuickPanel />);
    fireEvent.click(await screen.findByText("下一页"));
    await screen.findByText("内容80");
    expect(api.listActivities).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 80 }),
    );
    fireEvent.change(screen.getByLabelText("来源应用"), {
      target: { value: "@Safari" },
    });
    await screen.findByText("一号");
    expect(api.listActivities).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 0, sourceApp: "Safari" }),
    );
  });
  it("自动粘贴缺少权限时保留复制结果，点击后才跳转辅助功能", async () => {
    api.pastePrevious.mockResolvedValue("needsAccessibility");
    render(<QuickPanel />);
    fireEvent.contextMenu(await screen.findByText("一号"));
    fireEvent.click(screen.getByText("复制并粘贴到原应用"));
    const open = await screen.findByText("打开辅助功能设置");
    expect(api.copyActivity).toHaveBeenCalledWith("1");
    expect(api.openScreenCaptureSettings).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(open);
    });
    expect(api.openScreenCaptureSettings).toHaveBeenCalledWith(true);
  });
});
