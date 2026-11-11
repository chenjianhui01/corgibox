import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QuickPanel } from "./QuickPanel";

describe("快速面板", () => {
  it("显示截图入口和搜索框", () => {
    render(<QuickPanel />);

    expect(
      screen.getByRole("button", { name: "区域截图" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "搜索历史" })).toBeInTheDocument();
  });
});
