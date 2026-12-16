import { useMemo } from "react";

// 只拆分可见摘要。匹配内容保留为文本节点，剪贴板里的 HTML 不会被执行。
export function useSearchHighlight(query: string) {
  return useMemo(() => {
    const words = [...new Set(query.trim().split(/\s+/).filter(Boolean))];
    if (!words.length) return (text: string) => text;
    const alternatives = words
      .sort((a, b) => b.length - a.length)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const matcher = new RegExp("(" + alternatives.join("|") + ")", "iu");
    return (text: string, focusMatch = false) => {
      const parts = text.split(matcher);
      if (focusMatch && parts.length > 1) {
        // 搜索片段最多带 14 个前置字符，过多换行或制表符会把命中词挤出缩略区。
        parts[0] = parts[0]
          .replace(/^[\s\S]*[\r\n](?=[^\r\n]*[\r\n])/, "…")
          .replace(/\t/g, " ");
      }
      return parts.map((part, i) =>
        i % 2 ? (
          <mark className="search-hit" key={i}>
            {part}
          </mark>
        ) : (
          part
        ),
      );
    };
  }, [query]);
}
