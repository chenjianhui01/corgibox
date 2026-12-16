import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LogsView } from "./LogsView";

describe("日志与诊断", () => {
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
