import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("应用外壳", () => {
  it("可以在活动列表和日志页面之间切换", async () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { name: "全部记录" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("button", { name: "日志与诊断" }));

    expect(
      await screen.findByRole("heading", { name: "日志与诊断" }),
    ).toBeInTheDocument();
  });
});
