import { afterEach, expect, it } from "vitest";
import { t, errorText, setInterfaceLanguage } from "./i18n";
import { languageLabel, preferredTarget, defaultLanguages } from "./languages";
import english from "./en.json";

afterEach(() => setInterfaceLanguage("zh-CN"));

it("保留所有插值，避免再次处理用户内容", () => {
  const slots = (s: string) => s.match(/\{\d+\}/g)?.sort() ?? [];
  for (const [key, value] of Object.entries(english)) {
    expect(slots(value), key).toEqual(slots(key));
  }
  setInterfaceLanguage("en");
  expect(t("{0}失败，请重试", "截图{0}$&")).toBe("截图{0}$& failed. Try again");
  expect(errorText("翻译请求过于频繁，请稍后重试（HTTP 429）")).toBe(
    "Too many requests. Try again later. (HTTP 429)",
  );
  expect(errorText("original detail")).toBe("original detail");
});

it("界面语言只修改语言名称的展示，不改变智能翻译方向", () => {
  setInterfaceLanguage("en");
  expect(languageLabel("zh-Hans")).toBe("Simplified Chinese");
  expect(preferredTarget("en", defaultLanguages)).toBe("zh-Hans");
  setInterfaceLanguage("zh-CN");
  expect(languageLabel("zh-Hans")).toBe("简体中文");
});

it("界面字面量具有英文翻译", () => {
  const files = import.meta.glob<string>(
    ["../**/*.{ts,tsx}", "!../**/*.test.*"],
    { query: "?raw", import: "default", eager: true },
  );
  const missing = new Set<string>();
  for (const code of Object.values(files)) {
    for (const [, token] of code.matchAll(
      /\bt\(\s*("(?:[^"\\]|\\.)*")\s*[,)]/g,
    )) {
      const key = JSON.parse(token);
      if (/[\u4e00-\u9fff]/.test(key) && !Object.hasOwn(english, key))
        missing.add(key);
    }
  }
  expect([...missing]).toEqual([]);
});
