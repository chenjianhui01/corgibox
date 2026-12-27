import { fireEvent, render, screen } from "@testing-library/react";
import { it, expect } from "vitest";
import { AppearanceSettings } from "./AppearanceSettings";
it("主题立即生效，恢复外观默认值不移除其他偏好", () => {
  localStorage.setItem("sidebar", "wide");
  render(<AppearanceSettings />);
  fireEvent.change(screen.getByLabelText("外观模式"), {
    target: { value: "dark" },
  });
  expect(document.documentElement.dataset.theme).toBe("dark");
  fireEvent.change(screen.getByLabelText("网格密度"), {
    target: { value: "large" },
  });
  fireEvent.click(screen.getByLabelText("时间分组"));
  expect(localStorage.getItem("grid-density")).toBe("large");
  expect(localStorage.getItem("history-groups")).toBe("off");
  fireEvent.click(screen.getByText("恢复本页默认"));
  expect(screen.getByLabelText("外观模式")).toHaveValue("system");
  expect(screen.getByLabelText("网格密度")).toHaveValue("regular");
  expect(screen.getByLabelText("时间分组")).toBeChecked();
  expect(localStorage.getItem("sidebar")).toBe("wide");
  localStorage.removeItem("sidebar");
});
