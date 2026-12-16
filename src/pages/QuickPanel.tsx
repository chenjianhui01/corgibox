import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Clipboard,
  FileText,
  Heart,
  Image as ImageIcon,
  Search,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  copyActivity,
  getClipboardPreview,
  listActivities,
} from "../lib/tauri";
import { useAppEvent } from "../lib/useAppEvent";
import type { ActivityRecord, ClipboardPreview } from "../types";

const tabs = [
  ["all", "全部", Clipboard],
  ["text", "文本", FileText],
  ["image", "图片", ImageIcon],
  ["favorites", "收藏", Heart],
] as const;

export function QuickPanel() {
  const [tab, setTab] = useState<(typeof tabs)[number][0]>("all");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<ActivityRecord[]>([]);
  const [index, setIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<ClipboardPreview | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const copying = useRef(false);
  const current = items[index];

  // macOS 的部分输入法会先发送 beforeinput，再发送键码为 229 的空格键事件。
  // 只在空搜索框拦截单独的空格，拼音选词和多词查询仍交给输入法。
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    const guardSpace = (event: InputEvent) => {
      if (
        !event.isComposing &&
        !field.value &&
        event.inputType === "insertText" &&
        event.data === " "
      ) {
        event.preventDefault();
      }
    };
    field.addEventListener("beforeinput", guardSpace);
    return () => field.removeEventListener("beforeinput", guardSpace);
  }, []);

  useAppEvent("clipboard-updated", () => {
    if (!previewing) setRefresh((value) => value + 1);
  });
  useEffect(() => {
    let stale = false;
    setLoading(true);
    setError("");
    const timer = window.setTimeout(
      () => {
        void listActivities({
          kind: "clipboard",
          query: query.trim(),
          favoriteOnly: tab === "favorites",
          clipboardType: tab === "text" || tab === "image" ? tab : undefined,
          limit: 80,
        })
          .then((rows) => {
            if (!stale) {
              setItems(rows);
              setIndex(0);
            }
          })
          .catch((e) => {
            if (!stale) {
              setItems([]);
              setError(String(e));
            }
          })
          .finally(() => {
            if (!stale) setLoading(false);
          });
      },
      query ? 120 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, tab, refresh]);

  useEffect(() => {
    if (!previewing) {
      input.current?.focus();
      selected.current?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (!current) return;
    let stale = false;
    setError("");
    setPreview(null);
    void getClipboardPreview(current.id)
      .then((result) => {
        if (!stale) setPreview(result);
      })
      .catch((e) => {
        if (!stale) setError(String(e));
      });
    return () => {
      stale = true;
    };
  }, [current, previewing, loading]);

  const close = () => getCurrentWindow().close();
  const copy = async (item?: ActivityRecord) => {
    if (!item || loading || copying.current) return;
    copying.current = true;
    try {
      await copyActivity(item.id);
      await close();
    } catch (e) {
      copying.current = false;
      setError(String(e));
    }
  };

  return (
    <main
      className="quick-panel"
      onKeyDown={(event) => {
        const key = event.key;
        if (
          event.nativeEvent.isComposing ||
          (event.keyCode === 229 && key !== " ")
        )
          return;
        if (key === "Escape") {
          if (previewing) setPreviewing(false);
          else void close();
        } else if (key === "Enter" && event.target === input.current) {
          void copy(current);
        } else if (key === " " && (previewing || !query)) {
          if (current && !loading) setPreviewing(!previewing);
        } else if (event.metaKey && /^[1-9]$/.test(key)) {
          void copy(items[Number(key) - 1]);
        } else if (!previewing && (key === "ArrowDown" || key === "ArrowUp")) {
          setIndex((i) =>
            Math.max(
              0,
              Math.min(items.length - 1, i + (key === "ArrowDown" ? 1 : -1)),
            ),
          );
        } else return;
        event.preventDefault();
      }}
    >
      <header>
        <Search size={19} />
        <input
          ref={input}
          autoFocus
          aria-label="搜索剪贴板"
          placeholder="搜索剪贴板内容或来源应用"
          value={query}
          readOnly={previewing}
          onChange={(e) => setQuery(e.target.value)}
          aria-controls="quick-list"
          aria-activedescendant={current ? "clip-" + index : undefined}
        />
        <button aria-label="关闭快速面板" onClick={() => void close()}>
          <X size={17} />
        </button>
      </header>
      <nav aria-label="剪贴板分类">
        {tabs.map(([key, label, Icon]) => (
          <button
            key={key}
            aria-pressed={tab === key}
            onClick={() => {
              setPreviewing(false);
              setTab(key);
              input.current?.focus();
            }}
          >
            <Icon size={14} />
            {label}
          </button>
        ))}
        {current && (
          <button
            className="quick-preview"
            onClick={() => {
              setPreviewing(!previewing);
              input.current?.focus();
            }}
          >
            {previewing ? "返回列表" : "预览"}
          </button>
        )}
      </nav>
      <section id="quick-list" aria-busy={loading}>
        {error && <p role="alert">{error}</p>}
        {previewing ? (
          <div className="quick-detail">
            {preview?.imagePath ? (
              <img src={convertFileSrc(preview.imagePath)} alt="剪贴板图片" />
            ) : (
              (preview?.text ?? (!error && "正在读取…"))
            )}
          </div>
        ) : loading ? (
          <p>正在搜索…</p>
        ) : items.length === 0 && !error ? (
          <p>{query ? "未找到匹配记录" : "暂无剪贴板记录"}</p>
        ) : (
          items.map((item, i) => (
            <button
              key={item.id}
              id={"clip-" + i}
              ref={i === index ? selected : null}
              aria-current={index === i}
              onClick={() => void copy(item)}
            >
              <span className="quick-icon">
                {item.previewPath ? (
                  <img
                    loading="lazy"
                    src={convertFileSrc(item.previewPath)}
                    alt=""
                  />
                ) : item.text ? (
                  <FileText size={18} />
                ) : (
                  <ImageIcon size={18} />
                )}
              </span>
              <span>
                <strong>{item.text || item.title}</strong>
                <small>
                  {item.sourceAppName || "剪贴板"} ·{" "}
                  {new Date(item.createdAt).toLocaleString("zh-CN")}
                </small>
              </span>
              {item.favorite && <Heart size={13} fill="currentColor" />}
              {i < 9 && <kbd>⌘{i + 1}</kbd>}
            </button>
          ))
        )}
      </section>
      <footer>
        <span>↑ ↓ 选择</span>
        <span>
          {previewing ? "空格 返回" : query ? "点击预览" : "空格 预览"}
        </span>
        <span>Esc 关闭</span>
        <strong>↵ 复制</strong>
      </footer>
    </main>
  );
}
