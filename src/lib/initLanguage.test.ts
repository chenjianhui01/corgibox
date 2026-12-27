import { expect, it, vi } from "vitest";
import { locale, setInterfaceLanguage } from "./i18n";

const ipc = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: ipc.invoke,
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: ipc.listen }));

it("预热窗口收到语言事件后不被迟到的启动配置覆盖", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {
    metadata: { currentWindow: { label: "capture-overlay" } },
  });
  let finish!: (value: string) => void;
  ipc.invoke.mockReturnValue(
    new Promise<string>((resolve) => {
      finish = resolve;
    }),
  );
  ipc.listen.mockResolvedValue(() => {});
  try {
    await import("./initLanguage");
    expect(ipc.invoke).toHaveBeenCalledWith("ui_language");
    const [name, handler] = ipc.listen.mock.calls[0];
    expect(name).toBe("ui-language-changed");
    handler({ payload: "en" });
    finish("zh-CN");
    await Promise.resolve();
    expect(locale()).toBe("en");
    handler({ payload: "zh-CN" });
    expect(locale()).toBe("zh-CN");
  } finally {
    vi.unstubAllGlobals();
    setInterfaceLanguage("zh-CN");
  }
});
