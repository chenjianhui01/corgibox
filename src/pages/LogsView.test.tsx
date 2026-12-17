import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LogsView } from "./LogsView";

import * as native from "../lib/tauri";

vi.mock("../lib/tauri", () => ({
  isTauri: () => true,
  readLogs: vi.fn(),
  readLogPage: vi.fn(),
  releaseLogQuery: vi.fn(async () => {}),
  confirmAction: vi.fn(async () => true),
  clearLogs: vi.fn(async () => {}),
}));
const rows = Array.from({ length: 123 }, (_, i) => ({
  timestamp: "2026-12-17T01:02:03Z",
  level: "info" as const,
  module: i % 2 ? "ocr" : "capture",
  message: "记录-" + (i + 1),
}));
const button = (name: string) => screen.getByRole("button", { name });
const pageInput = () => screen.getByLabelText("跳转页码");

describe("日志与诊断", () => {
  afterEach(() => {
    localStorage.removeItem("log-page-size");
    vi.clearAllMocks();
    vi.mocked(native.readLogs).mockReset();
    vi.mocked(native.readLogPage).mockReset();
  });
  it("日志分页替换当前页，支持首末页、回车跳页和独立的每页数量", () => {
    const first = render(<LogsView initialLogs={rows} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(50);
    expect(screen.getByText("共 123 条")).toBeVisible();
    expect(button("首页")).toBeDisabled();
    fireEvent.click(button("末页"));
    expect(pageInput()).toHaveValue(3);
    expect(screen.getAllByRole("listitem")).toHaveLength(23);
    expect(button("下一页")).toBeDisabled();
    fireEvent.change(pageInput(), { target: { value: "2" } });
    fireEvent.submit(pageInput().closest("form")!);
    expect(screen.getByText("记录-51")).toBeVisible();
    expect(screen.queryByText("记录-1")).toBeNull();
    fireEvent.click(button("上一页"));
    expect(pageInput()).toHaveValue(1);
    fireEvent.click(button("下一页"));
    fireEvent.change(screen.getByLabelText("每页记录数"), {
      target: { value: "20" },
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(20);
    expect(pageInput()).toHaveValue(1);
    first.unmount();
    render(<LogsView initialLogs={rows} />);
    expect(screen.getByLabelText("每页记录数")).toHaveValue("20");
    fireEvent.click(button("末页"));
    fireEvent.change(screen.getByLabelText("按模块筛选"), {
      target: { value: "ocr" },
    });
    expect(pageInput()).toHaveValue(1);
    expect(screen.getByText("共 61 条")).toBeVisible();
    fireEvent.click(button("末页"));
    fireEvent.click(button("首页"));
    expect(screen.getByText("记录-2")).toBeVisible();
    fireEvent.click(button("下一页"));
    fireEvent.change(screen.getByLabelText("搜索日志"), {
      target: { value: "记录-100" },
    });
    expect(screen.getByText("共 1 条")).toBeVisible();
    expect(pageInput()).toHaveValue(1);
    expect(screen.getByText("记录-100")).toBeVisible();
    fireEvent.change(screen.getByLabelText("按级别筛选"), {
      target: { value: "error" },
    });
    expect(screen.getByText("共 0 条")).toBeVisible();
    expect(button("下一页")).toBeDisabled();
  });
  it("先展示首批记录再补总数，翻页及改变页大小复用同一查询，刷新和清空释放旧索引", async () => {
    const first = {
      entries: rows.slice(0, 50),
      modules: ["ocr", "capture"],
      total: rows.length,
    };
    let complete!: (result: typeof first) => void;
    const read = vi.mocked(native.readLogs);
    read
      .mockResolvedValue(first)
      .mockImplementationOnce(async (_id, _size, _filters, show) => {
        show(first.entries);
        return new Promise((resolve) => {
          complete = resolve;
        });
      });
    vi.mocked(native.readLogPage).mockImplementation(async (_id, page, size) =>
      rows.slice((page - 1) * size, page * size),
    );
    const view = render(<LogsView />);
    await screen.findByText("记录-1");
    expect(screen.getByText("正在统计…")).toBeVisible();
    expect(button("下一页")).toBeDisabled();
    await act(async () => complete(first));
    const id = read.mock.calls[0][0];
    fireEvent.click(button("下一页"));
    await screen.findByText("记录-51");
    expect(native.readLogPage).toHaveBeenCalledWith(id, 2, 50);
    fireEvent.change(screen.getByLabelText("每页记录数"), {
      target: { value: "100" },
    });
    await screen.findByText("记录-1");
    expect(native.readLogPage).toHaveBeenLastCalledWith(id, 1, 100);
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(button("末页"));
    await screen.findByText("记录-123");
    fireEvent.click(button("刷新"));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(pageInput()).toHaveValue(1);
    expect(native.releaseLogQuery).toHaveBeenCalledWith(id);
    read.mockResolvedValueOnce({ entries: [], modules: [], total: 0 });
    fireEvent.click(button("清空"));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    await screen.findByText("没有匹配的日志");
    expect(native.clearLogs).toHaveBeenCalledOnce();
    expect(pageInput()).toHaveValue(1);
    expect(button("末页")).toBeDisabled();
    view.unmount();
    expect(native.releaseLogQuery).toHaveBeenCalledTimes(3);
  });
  it("旧页延迟返回时不能覆盖新筛选，失败支持重试", async () => {
    const read = vi.mocked(native.readLogs);
    read
      .mockResolvedValueOnce({
        entries: rows.slice(0, 50),
        modules: ["ocr"],
        total: 123,
      })
      .mockRejectedValueOnce("文件不可用")
      .mockResolvedValueOnce({
        entries: [rows[1]],
        modules: ["ocr"],
        total: 1,
      });
    let resolve!: (data: typeof rows) => void;
    vi.mocked(native.readLogPage).mockImplementationOnce(
      async () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    render(<LogsView />);
    await screen.findByText("记录-1");
    fireEvent.click(button("下一页"));
    fireEvent.change(screen.getByLabelText("按模块筛选"), {
      target: { value: "ocr" },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("文件不可用");
    fireEvent.click(button("重试"));
    await screen.findByText("记录-2");
    await act(async () => resolve(rows.slice(50)));
    expect(screen.queryByText("记录-51")).toBeNull();
    expect(read.mock.calls[2][2].module).toBe("ocr");
  });

  it("支持长截图、应用启动、设置及新模块", () => {
    render(
      <LogsView
        initialLogs={[
          {
            module: "custom_task",
            level: "warn",
            message: "任务延迟",
            timestamp: "2026-12-16T00:00:00Z",
          },
        ]}
      />,
    );
    for (const name of ["长截图", "应用", "设置", "custom_task"]) {
      expect(screen.getByRole("option", { name })).toBeInTheDocument();
    }
    fireEvent.change(screen.getByLabelText("按模块筛选"), {
      target: { value: "custom_task" },
    });
    expect(screen.getByText("任务延迟")).toBeVisible();
  });
  it("模块和级别可组合筛选，并可独立恢复全部选项", () => {
    render(
      <LogsView
        initialLogs={[
          {
            timestamp: "2026-11-11T00:00:00Z",
            level: "info",
            module: "capture",
            message: "开始截图",
          },
          {
            timestamp: "2026-11-11T00:00:01Z",
            level: "error",
            module: "ocr",
            message: "识别失败",
          },
          {
            timestamp: "2026-11-11T00:00:02Z",
            level: "info",
            module: "ocr",
            message: "开始识别",
          },
        ]}
      />,
    );

    const moduleFilter = screen.getByRole("combobox", { name: "按模块筛选" });
    const levelFilter = screen.getByRole("combobox", { name: "按级别筛选" });

    fireEvent.change(moduleFilter, { target: { value: "ocr" } });
    expect(screen.getByText("开始识别")).toBeInTheDocument();

    expect(screen.getByText("识别失败")).toBeInTheDocument();
    expect(screen.queryByText("开始截图")).not.toBeInTheDocument();

    fireEvent.change(levelFilter, { target: { value: "info" } });
    expect(screen.getByText("开始识别")).toBeInTheDocument();
    expect(screen.queryByText("识别失败")).not.toBeInTheDocument();
    expect(screen.queryByText("开始截图")).not.toBeInTheDocument();

    fireEvent.change(moduleFilter, { target: { value: "all" } });
    expect(screen.getByText("开始截图")).toBeInTheDocument();
    expect(screen.queryByText("识别失败")).not.toBeInTheDocument();

    fireEvent.change(levelFilter, { target: { value: "all" } });
    expect(screen.getByText("识别失败")).toBeInTheDocument();
  });
});
