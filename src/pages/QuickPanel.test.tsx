import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QuickPanel } from "./QuickPanel";

describe("快速面板", () => {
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
});
