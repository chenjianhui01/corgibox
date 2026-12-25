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
  const downloads = "/fixture/Downloads";
  const fileName = "20261116155640.png";
  const savePath = `${downloads}/${fileName}`;

  beforeEach(() => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      value: {},
    });
    pathApi.downloadDir.mockReset();
    pathApi.downloadDir.mockResolvedValue(downloads);
    pathApi.join.mockReset();
    pathApi.join.mockResolvedValue(savePath);
    dialogApi.save.mockReset();
    dialogApi.save.mockResolvedValue(savePath);
  });

  it("使用本地时间生成 14 位时间戳文件名", () => {
    const date = new Date(2026, 10, 16, 15, 56, 40);

    expect(captureSaveFileName(date)).toBe("20261116155640.png");
  });

  it("默认打开系统下载目录并允许选择其他目录", async () => {
    const selected = await chooseCaptureSavePath(fileName);

    expect(pathApi.downloadDir).toHaveBeenCalledTimes(1);
    expect(pathApi.join).toHaveBeenCalledWith(downloads, fileName);
    expect(dialogApi.save).toHaveBeenCalledWith({
      defaultPath: savePath,
      filters: [{ name: "PNG 图片", extensions: ["png"] }],
    });
    expect(selected).toBe(savePath);
  });
});
