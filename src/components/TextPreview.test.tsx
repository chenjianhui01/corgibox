import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it, vi, expect } from "vitest";
import { TextPreview } from "./TextPreview";
const get = vi.hoisted(() => vi.fn());
vi.mock("../lib/tauri", () => ({ getClipboardPreview: get }));
it("正文查找使用字节游标定位，按 UTF-16 选择并支持反向跳转至零", async () => {
  const source = {
    id: "1",
    contentType: "text" as const,
    text: "词 词",
    imagePath: null,
    width: null,
    height: null,
    createdAt: "",
    sourceAppName: null,
  };
  const match = (offset: number, index: number) => ({
    ...source,
    search: "词",
    page: 0,
    pageCount: 1,
    matchOffset: offset,
    matchStart: index,
    matchEnd: index + 1,
  });
  get
    .mockResolvedValueOnce(match(0, 0))
    .mockResolvedValueOnce(match(4, 2))
    .mockResolvedValueOnce(match(0, 0));
  render(<TextPreview preview={source} onCopy={vi.fn()} />);
  fireEvent.keyDown(window, { metaKey: true, key: "f" });
  const input = await screen.findByRole("searchbox", { name: "在正文中查找" });
  fireEvent.change(input, { target: { value: "词" } });
  for (const [index, back] of [
    [0, false],
    [2, false],
    [0, true],
  ] as const) {
    fireEvent.keyDown(input, { key: "Enter", shiftKey: back });
    await waitFor(() =>
      expect(document.querySelector("textarea")?.selectionEnd).toBe(index + 1),
    );
  }
  expect(get).toHaveBeenNthCalledWith(2, "1", 0, "词", 0, false);
  expect(get).toHaveBeenNthCalledWith(3, "1", 0, "词", 4, true);
});
