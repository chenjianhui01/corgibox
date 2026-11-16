import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureSaveFileName, chooseCaptureSavePath } from "./tauri";

const pathApi = vi.hoisted(() => ({
  downloadDir: vi.fn(),
  join: vi.fn(),
}));
const dialogApi = vi.hoisted(() => ({
  confirm: vi.fn(),
  message: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/path", () => pathApi);
vi.mock("@tauri-apps/plugin-dialog", () => dialogApi);

describe("截图另存为路径", () => {
  beforeEach(() => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      value: {},
    });
    pathApi.downloadDir.mockReset();
    pathApi.downloadDir.mockResolvedValue("/Users/mac/Downloads");
    pathApi.join.mockReset();
    pathApi.join.mockResolvedValue(
      "/Users/mac/Downloads/20261116155640.png",
    );
    dialogApi.save.mockReset();
    dialogApi.save.mockResolvedValue(
      "/Users/mac/Downloads/20261116155640.png",
    );
  });

  it("使用本地时间生成 14 位时间戳文件名", () => {
    const date = new Date(2026, 10, 16, 15, 56, 40);

    expect(captureSaveFileName(date)).toBe("20261116155640.png");
  });

  it("默认打开系统下载目录并允许选择其他目录", async () => {
    const selected = await chooseCaptureSavePath("20261116155640.png");

    expect(pathApi.downloadDir).toHaveBeenCalledTimes(1);
    expect(pathApi.join).toHaveBeenCalledWith(
      "/Users/mac/Downloads",
      "20261116155640.png",
    );
    expect(dialogApi.save).toHaveBeenCalledWith({
      defaultPath: "/Users/mac/Downloads/20261116155640.png",
      filters: [{ name: "PNG 图片", extensions: ["png"] }],
    });
    expect(selected).toBe("/Users/mac/Downloads/20261116155640.png");
  });
});
