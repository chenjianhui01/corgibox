import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LogsView } from "./LogsView";

describe("日志与诊断", () => {
  it("可以按模块筛选日志", () => {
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
        ]}
      />,
    );

    fireEvent.change(screen.getByLabelText("按模块筛选"), {
      target: { value: "ocr" },
    });

    expect(screen.getByText("识别失败")).toBeInTheDocument();
    expect(screen.queryByText("开始截图")).not.toBeInTheDocument();
  });
});
