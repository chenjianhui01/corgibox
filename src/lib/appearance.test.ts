import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function nativeWindow(label: string) {
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    metadata: { currentWindow: { label } },
    invoke,
  });
  return invoke;
}

it("从已保留的深色模式启动，同步原生标题栏，跟随系统时解除覆盖", async () => {
  const invoke = nativeWindow("main");
  const scheme = { matches: false, addEventListener: vi.fn() };
  vi.stubGlobal("matchMedia", () => scheme);
  localStorage.setItem("theme", "dark");
  const { applyAppearance } = await import("./appearance");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(invoke).toHaveBeenCalledWith(
    "plugin:app|set_app_theme",
    {
      theme: "dark",
    },
    undefined,
  );
  applyAppearance();
  expect(invoke).toHaveBeenCalledTimes(1);
  localStorage.setItem("theme", "light");
  applyAppearance();
  expect(invoke).toHaveBeenLastCalledWith(
    "plugin:app|set_app_theme",
    {
      theme: "light",
    },
    undefined,
  );
  localStorage.removeItem("theme");
  applyAppearance();
  expect(invoke).toHaveBeenLastCalledWith(
    "plugin:app|set_app_theme",
    {
      theme: null,
    },
    undefined,
  );
  scheme.matches = true;
  scheme.addEventListener.mock.calls[0][1]();
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("辅助窗口只更新自身配色，不改动应用原生外观", async () => {
  const invoke = nativeWindow("quick-panel");
  localStorage.setItem("theme", "dark");
  await import("./appearance");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(invoke).not.toHaveBeenCalled();
});
