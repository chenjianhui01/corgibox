import { errorText, t, locale, useInterfaceLanguage } from "../lib/i18n";
import {formatGifSize} from "../lib/gif";
import { useSearchHighlight } from "../components/SearchHighlight";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Ellipsis,
  Clipboard,
  Copy,
  Eye,
  FileText,
  Heart,
  Image as ImageIcon,
  Search,
  X,
  Timer,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import {
  getClipboardPreview,
  activitySources,
  clipboardOcr,
  clipboardTranslate,
  cancelTranslation,
  copyMergedText,
  deleteActivity,
  getTranslationModelConfig,
  showWindow,
  pastePrevious,
  openScreenCaptureSettings,
  toggleActivityFavorite,
  toggleActivityPinned,
  copyActivity,
  copyClipboardSelection,
  listActivities,
} from "../lib/tauri";
import { missingTranslationSetting, setupHints } from "../lib/translationSetup";
import { useAppEvent } from "../lib/useAppEvent";
import type { ActivityRecord } from "../types";
import { FailureNotice, Select } from "../components/Controls";
import { QuickPreview } from "./QuickPreview";

const timestamp = () =>
  new Intl.DateTimeFormat(locale(), {
    dateStyle: "short",
    timeStyle: "medium",
  });

const tabs = [
  ["all", "全部", Clipboard],
  ["text", "文本", FileText],
  ["image", "图片", ImageIcon],
  ["gif", "GIF", ImageIcon],
  ["favorites", "收藏", Heart],
] as const;

export function QuickPanel() {
  const lang = useInterfaceLanguage();
  const dateFormat = useMemo(timestamp, [lang]);
  const [separator, splitBy] = useState("\n");
  const [sources, setSources] = useState<string[]>([]);
  const [source, setSource] = useState("");
  const [page, setPage] = useState(0);
  const [timerMenu, setTimerMenu] = useState(false);
  const [more, setMore] = useState(false);
  const [review, setReview] = useState(false);
  const [marked, setMarked] = useState<string[]>([]);
  const [menu, setMenu] = useState<ActivityRecord | null>(null);
  const [setupHint, setSetupHint] = useState("");
  const [confirm, setConfirm] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<(typeof tabs)[number][0]>("all");
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const deferredRefresh = useRef(false);
  const previousFilter = useRef("");
  const anchor = useRef<{ id: string; offset: number } | null>(null);
  const selection = useRef({ id: "", index: 0 });
  const [items, setItems] = useState<ActivityRecord[]>([]);
  const [index, setIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const list = useRef<HTMLElement>(null);
  const scrollTop = useRef(0);
  const previewRoot = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const copying = useRef(false);
  const current = items[index];
  const highlight = useSearchHighlight(query);
  useLayoutEffect(() => {
    selection.current = { id: current?.id ?? "", index };
  }, [index, current]);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const saved = anchor.current;
    anchor.current = null;
    if (saved) {
      const i = items.findIndex((r) => r.id === saved.id);
      const row = document.getElementById("clip-" + i)?.parentElement;
      if (row) node.scrollTop += row.getBoundingClientRect().top - saved.offset;
    }
  }, [items]);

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

  useEffect(() => {
    let stale = false;
    activitySources()
      .then((names) => {
        if (!stale) {
          setSources(names);
          setSource((old) => (old && !names.includes(old.slice(1)) ? "" : old));
        }
      })
      .catch((e) => setError(errorText(e)));
    return () => {
      stale = true;
    };
  }, [refresh]);
  useEffect(() => {
    if (menu) document.querySelector<HTMLElement>(".quick-tools")?.focus();
    else if (!review) input.current?.focus({ preventScroll: true });
  }, [menu, review]);
  useEffect(() => {
    if (timerMenu)
      document
        .querySelector<HTMLButtonElement>(".pause-backdrop button")
        ?.focus();
  }, [timerMenu]);
  const operation = useRef("");
  function cancelWork() {
    const id = operation.current;
    operation.current = "";
    if (id) void cancelTranslation(id).catch(() => {});
    setBusy(false);
  }
  function dismiss() {
    cancelWork();
    setMenu(null);
    setConfirm("");
    setResult(null);
    input.current?.focus();
  }
  useAppEvent<string[]>("history-deleted", (ids) => {
    if (menu && ids.includes(menu.id)) dismiss();
    setMarked((idsNow) => idsNow.filter((id) => !ids.includes(id)));
    if (current && ids.includes(current.id)) setPreviewing(false);
    setRefresh((v) => v + 1);
  });
  useAppEvent("capture-completed", () => {
    if (tab === "gif") setRefresh((v) => v + 1);
  });
  useAppEvent("clipboard-updated", () => {
    if (previewing) deferredRefresh.current = true;
    else setRefresh((value) => value + 1);
  });
  useEffect(() => {
    if (composing) return;
    let stale = false;
    const filter = JSON.stringify([tab, query, source, page]);
    const preserve = previousFilter.current === filter;
    if (!preserve) {
      setLoading(true);
      scrollTop.current = 0;
      if (list.current) list.current.scrollTop = 0;
    }
    setError("");
    const timer = window.setTimeout(
      () => {
        void listActivities({
          kind: tab === "gif" ? "capture" : "clipboard",
          contentType: tab === "gif" ? "gif" : undefined,
          query: query.trim(),
          favoriteOnly: tab === "favorites",
          clipboardType: tab === "text" || tab === "image" ? tab : undefined,
          sourceApp: source ? source.slice(1) : undefined,
          offset: page * 80,
          limit: 81,
        })
          .then((rows) => {
            if (!stale) {
              if (preserve && previewRoot.current) {
                deferredRefresh.current = true;
                return;
              }
              if (!rows.length && page) {
                setPage(page - 1);
                return;
              }
              setMore(rows.length > 80);
              rows = rows.slice(0, 80);
              previousFilter.current = filter;
              const before = selection.current;
              const i = preserve
                ? rows.findIndex((r) => r.id === before.id)
                : -1;
              const active = document.getElementById(
                "clip-" + before.index,
              )?.parentElement;
              if (i >= 0 && active && list.current?.scrollTop) {
                anchor.current = {
                  id: before.id,
                  offset: active.getBoundingClientRect().top,
                };
              }
              setItems(rows);
              setIndex(
                !preserve
                  ? 0
                  : i >= 0
                    ? i
                    : Math.max(0, Math.min(before.index, rows.length - 1)),
              );
            }
          })
          .catch((e) => {
            if (!stale) {
              if (!preserve) setItems([]);
              setError(errorText(e));
            }
          })
          .finally(() => {
            if (!stale) setLoading(false);
          });
      },
      query ? 120 : preserve ? 65 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, tab, refresh, composing, source, page]);

  useLayoutEffect(() => {
    if (previewing) previewRoot.current?.focus({ preventScroll: true });
  }, [previewing, index]);

  useLayoutEffect(() => {
    if (!previewing) {
      input.current?.focus({ preventScroll: true });
      if (list.current) list.current.scrollTop = scrollTop.current;
    }
  }, [previewing]);

  const openPreview = (i: number) => {
    if (!items[i] || loading) return;
    scrollTop.current = list.current?.scrollTop ?? 0;
    setError("");
    setIndex(i);
    setPreviewing(true);
  };
  const back = () => {
    setError("");
    setPreviewing(false);
    if (deferredRefresh.current) {
      deferredRefresh.current = false;
      setRefresh((v) => v + 1);
    }
  };
  const step = (delta: number) => {
    if (loading) return;
    const next = index + delta;
    if (!items[next]) return;
    setError("");
    setIndex(next);
    if (!previewing) {
      input.current?.focus({ preventScroll: true });
      document
        .getElementById("clip-" + next)
        ?.scrollIntoView?.({ block: "nearest" });
    }
  };

  const close = async () => {
    try {
      await getCurrentWindow().close();
    } catch (e) {
      copying.current = false;
      setError(t("关闭快速面板失败：") + errorText(e));
    }
  };
  const copy = async (item?: ActivityRecord, selection?: string) => {
    if (!item || loading || copying.current) return;
    copying.current = true;
    try {
      if (selection !== undefined) await copyClipboardSelection(selection);
      else await copyActivity(item.id);
      await close();
    } catch (e) {
      copying.current = false;
      setError(errorText(e));
    }
  };

  async function perform(action: (active: () => boolean) => Promise<void>) {
    if (busy) return;
    const token = "panel-" + crypto.randomUUID();
    operation.current = token;
    const active = () => token === operation.current;
    setBusy(true);
    setError("");
    try {
      await action(active);
    } catch (e) {
      if (!active()) return;
      dismiss();
      setError(errorText(e));
      scrollTop.current = list.current?.scrollTop ?? scrollTop.current;
    } finally {
      if (active()) {
        operation.current = "";
        setBusy(false);
      }
    }
  }
  function toggleMark(id: string) {
    setMarked((ids) =>
      ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
    );
  }
  return (
    <main
      className="quick-panel"
      onMouseDown={(event) => {
        if (event.target instanceof Element && event.target.closest("button"))
          event.preventDefault();
      }}
      onKeyDown={(event) => {
        const key = event.key;
        if (review) {
          if (key === "Escape") setReview(false);
          return;
        }
        if (timerMenu) {
          if (key === "Escape") setTimerMenu(false);
          return;
        }
        if (menu) {
          if (key === "Escape") dismiss();
          return;
        }
        if (
          event.target instanceof HTMLSelectElement ||
          event.nativeEvent.isComposing ||
          (event.keyCode === 229 && key !== " ")
        )
          return;
        if (key === "Escape") {
          if (previewing) back();
          else void close();
        } else if (event.metaKey && /^[1-9]$/.test(key)) {
          void copy(items[Number(key) - 1]);
        } else if (
          key === "Enter" &&
          !(event.target instanceof HTMLButtonElement)
        ) {
          void copy(current);
        } else if (
          key === " " &&
          (previewing || !query) &&
          !(event.target instanceof HTMLButtonElement)
        ) {
          if (!event.repeat) previewing ? back() : openPreview(index);
        } else if (!previewing && (key === "ArrowDown" || key === "ArrowUp")) {
          step(key === "ArrowDown" ? 1 : -1);
        } else if (
          previewing &&
          (key === "ArrowLeft" || key === "ArrowRight") &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.altKey &&
          !(event.target instanceof HTMLTextAreaElement)
        ) {
          step(key === "ArrowRight" ? 1 : -1);
        } else return;
        event.preventDefault();
      }}
    >
      <div
        className="quick-browser"
        inert={!!menu || timerMenu || review}
        hidden={previewing}
      >
        <header>
          <Search size={19} />
          <input
            ref={input}
            autoFocus
            aria-label={t("搜索剪贴板")}
            placeholder={t("搜索剪贴板内容或来源应用")}
            value={query}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
            aria-controls="quick-list"
            aria-activedescendant={current ? "clip-" + index : undefined}
          />
          <Select
            className="icon-text-button"
            aria-label={t("来源应用")}
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setPage(0);
            }}
          >
            <option value="">{t("全部来源")}</option>
            {sources.map((name) => (
              <option key={name} value={"@" + name}>
                {name || t("未知来源")}
              </option>
            ))}
          </Select>
          <button
            aria-label={t("临时暂停")}
            title={t("临时暂停")}
            aria-expanded={timerMenu}
            onClick={() => setTimerMenu(!timerMenu)}
          >
            <Timer size={16} />
          </button>
          <button aria-label={t("关闭快速面板")} onClick={() => void close()}>
            <X size={17} />
          </button>
        </header>
        <nav aria-label={t("剪贴板分类")}>
          {tabs.map(([key, label, Icon]) => (
            <button
              key={key}
              aria-pressed={tab === key}
              onClick={() => {
                setTab(key);
                setPage(0);
                input.current?.focus();
              }}
            >
              {key !== "gif" && <Icon size={14} />}
              {t(label)}
            </button>
          ))}
          {current && !loading && (
            <button
              className="quick-preview"
              onClick={() => openPreview(index)}
            >
              <Eye size={15} /> {t("预览")}
            </button>
          )}
        </nav>
        <section ref={list} id="quick-list" aria-busy={loading}>
          {error && (
            <FailureNotice
              message={error}
              retry={!items.length ? () => setRefresh((v) => v + 1) : undefined}
            />
          )}
          {loading ? (
            <p>{t("正在搜索…")}</p>
          ) : items.length === 0 && !error ? (
            <p>{query ? t("未找到匹配记录") : t("暂无剪贴板记录")}</p>
          ) : (
            items.map((item, i) => (
              <div
                key={item.id}
                className="quick-row"
                onContextMenu={(e) => {
                  e.preventDefault();
                  setIndex(i);
                  setMenu(item);
                }}
                onMouseMove={() => {
                  if (index !== i) {
                    input.current?.focus({ preventScroll: true });
                    setIndex(i);
                  }
                }}
                onFocus={() => setIndex(i)}
              >
                <button
                  id={"clip-" + i}
                  className="quick-record"
                  aria-current={index === i}
                  title={t("单击复制")}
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
                    <strong>
                      {marked.includes(item.id) && "✓ "}
                      {item.pinned && t("置顶 · ")}
                      {highlight(
                        item.matchPreview?.trim() ||
                          item.text ||
                          (item.mode === "gif" ? t("GIF 录制") : item.title),
                      )}
                    </strong>
                    <small>
                      {highlight(
                        item.sourceAppName ||
                          (item.mode === "gif" ? "GIF" : t("剪贴板")),
                      )}{" "}
                      · {dateFormat.format(new Date(item.createdAt))}{item.gif&&" · "+(item.gif.duration/1000).toFixed(1)+" s · "+formatGifSize(item.gif.bytes)}
                    </small>
                  </span>
                  {item.favorite && <Heart size={13} fill="currentColor" />}
                </button>
                {i < 9 && <kbd>⌘{i + 1}</kbd>}
                <div className="quick-row-actions">
                  <button
                    title={t("预览")}
                    aria-label={t("预览第 {0} 条", i + 1)}
                    onClick={() => openPreview(i)}
                  >
                    <Eye size={16} />
                  </button>
                  <button
                    title={t("复制")}
                    aria-label={t("复制第 {0} 条", i + 1)}
                    onClick={() => void copy(item)}
                  >
                    <Copy size={15} />
                  </button>
                  <button
                    aria-label={t("更多操作第 ") + (i + 1) + t(" 条")}
                    onClick={() => {
                      setIndex(i);
                      setMenu(item);
                    }}
                  >
                    <Ellipsis size={16} />
                  </button>
                </div>
              </div>
            ))
          )}
        </section>
        <footer>
          {marked.length ? (
            <>
              <button
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    if (separator === "\n") await copyMergedText(marked);
                    else await copyMergedText(marked, separator);
                    await close();
                  })
                }
              >
                {t("合并复制")} {marked.length} {t("条")}
              </button>
              <button disabled={busy} onClick={() => setReview(true)}>
                {t("预览排序")}
              </button>
              <Select
                aria-label={t("合并分隔符")}
                value={separator}
                onChange={(e) => splitBy(e.target.value)}
              >
                <option value={"\n"}>{t("换行")}</option>
                <option value=" ">{t("空格")}</option>
                <option value=", ">{t("逗号")}</option>
                <option value={"\n\n"}>{t("空行")}</option>
              </Select>
              <button onClick={() => setMarked([])}>{t("清空选择")}</button>
            </>
          ) : (
            <>
              <span>{t("↑ ↓ 选择")}</span>
              <span>{query ? t("点击预览") : t("空格 预览")}</span>
              <span>{t("Esc 关闭")}</span>
            </>
          )}
          {(page > 0 || more) && (
            <>
              <button
                disabled={!page || loading}
                onClick={() => setPage(page - 1)}
              >
                {t("上一页")}
              </button>
              {page + 1}
              <button
                disabled={!more || loading}
                onClick={() => setPage(page + 1)}
              >
                {t("下一页")}
              </button>
            </>
          )}
          <button
            className="quick-copy"
            disabled={!current || loading}
            onClick={() => void copy(current)}
          >
            <Copy size={14} />
            {t("复制")}
            <kbd>↵</kbd>
          </button>
        </footer>
      </div>
      {timerMenu && (
        <div
          className="quick-tools-backdrop pause-backdrop"
          onClick={() => setTimerMenu(false)}
        >
          <div
            className="quick-tools"
            role="dialog"
            aria-label={t("临时暂停")}
            onClick={(e) => e.stopPropagation()}
          >
            <b>{t("临时暂停")}</b>
            <span>{t("到期自动恢复监听。")}</span>
            {[5, 15, 30].map((minutes) => (
              <button
                type="button"
                key={minutes}
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    setTimerMenu(false);
                    await invoke("pause_for", { minutes });
                    await close();
                  })
                }
              >
                {t("{0} 分钟", minutes)}
              </button>
            ))}
            <button type="button" onClick={() => setTimerMenu(false)}>
              {t("取消")}
            </button>
          </div>
        </div>
      )}
      {previewing && current && (
        <div className="quick-viewer" ref={previewRoot} tabIndex={-1}>
          <QuickPreview
            query={query.trim()}
            key={current.id}
            item={current}
            index={index}
            total={items.length}
            onStep={step}
            onBack={back}
            onClose={close}
            onCopy={(selection) => copy(current, selection)}
            error={error}
          />
        </div>
      )}
      {review && (
        <MergeReview
          ids={marked}
          separator={separator}
          splitBy={splitBy}
          reorder={setMarked}
          back={() => setReview(false)}
          copy={async (ids) => {
            await copyMergedText(ids, separator);
            await close();
          }}
        />
      )}
      {menu && (
        <div
          className="quick-mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) dismiss();
          }}
        >
          <div
            role="dialog"
            tabIndex={-1}
            aria-modal="true"
            aria-label={t("记录操作")}
            className="quick-tools"
          >
            <b>
              {menu.sourceAppName || t("剪贴板")} ·{" "}
              {dateFormat.format(new Date(menu.createdAt))}
            </b>
            {busy ? (
              <>
                <span>{t("正在处理…")}</span>
                <button onClick={dismiss}>{t("取消")}</button>
              </>
            ) : result !== null ? (
              <>
                <textarea
                  autoFocus
                  onChange={(event) => setResult(event.target.value)}
                  aria-label={t("处理结果")}
                  value={result}
                />
                <button
                  onClick={() =>
                    void perform(async () => {
                      await copyClipboardSelection(result);
                      await close();
                    })
                  }
                >
                  {t("复制结果")}
                </button>
              </>
            ) : confirm === "setup" ? (
              <>
                <span>
                  {t("尚未配置翻译服务。")}
                  {setupHint}
                </span>
                <button
                  onClick={() => void perform(() => showWindow("translation"))}
                >
                  {t("前往配置")}
                </button>
              </>
            ) : confirm === "accessibility" ? (
              <>
                <span>
                  {t(
                    "已复制。自动粘贴需要辅助功能权限，也可以返回原应用按 ⌘V 粘贴。",
                  )}
                </span>
                <button
                  onClick={() =>
                    void perform(() => openScreenCaptureSettings(true))
                  }
                >
                  {t("打开辅助功能设置")}
                </button>
              </>
            ) : confirm === "delete" ? (
              <button
                onClick={() =>
                  void perform(async (active) => {
                    await deleteActivity(menu.id);
                    if (!active()) return;
                    dismiss();
                    setRefresh((v) => v + 1);
                  })
                }
              >
                {t("确认删除这条记录")}
              </button>
            ) : confirm ? (
              <>
                <span>
                  {t("将完整文本发送至")} {confirm}
                </span>
                <button
                  onClick={() =>
                    void perform(async (active) => {
                      const value = await clipboardTranslate(
                        menu.id,
                        confirm,
                        operation.current,
                      );
                      if (active()) setResult(value);
                    })
                  }
                >
                  {t("确认翻译")}
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() =>
                    void perform(async (active) => {
                      await copyActivity(menu.id);
                      if (!active()) return;
                      if (
                        (await pastePrevious()) === "needsAccessibility" &&
                        active()
                      )
                        setConfirm("accessibility");
                    })
                  }
                >
                  {t("复制并粘贴到原应用")}
                </button>
                <button
                  onClick={() =>
                    void perform(async (active) => {
                      await toggleActivityFavorite(menu.id);
                      if (!active()) return;
                      dismiss();
                      setRefresh((v) => v + 1);
                    })
                  }
                >
                  {menu.favorite ? t("取消收藏") : t("收藏记录")}
                </button>
                <button
                  onClick={() =>
                    void perform(async (active) => {
                      await toggleActivityPinned(menu.id);
                      if (!active()) return;
                      dismiss();
                      setRefresh((v) => v + 1);
                    })
                  }
                >
                  {menu.pinned ? t("取消置顶") : t("置顶")}
                </button>
                {menu.mode === "gif"?<>
                <button onClick={()=>void perform(async()=>{await invoke("gif_file_action",{id:menu.id,action:"copy"});dismiss();await close()})}>{t("复制文件")}</button>
                <button onClick={()=>void perform(async()=>{await invoke("open_capture_editor",{id:menu.id});dismiss()})}>{t("GIF 预览")}</button>
                </>: menu.text ? (
                  <>
                    <button
                      onClick={() =>
                        void perform(async (active) => {
                          const p = await getClipboardPreview(menu.id);
                          if (!active()) return;
                          if ((p.pageCount ?? 1) > 1)
                            throw new Error(
                              t("大文本请在分段预览中选取后复制"),
                            );
                          setResult(p.text ?? "");
                        })
                      }
                    >
                      {t("编辑后复制")}
                    </button>
                    <button
                      onClick={() => {
                        toggleMark(menu.id);
                        dismiss();
                      }}
                    >
                      {marked.includes(menu.id)
                        ? t("取消合并")
                        : t("加入合并复制")}
                    </button>
                    <button
                      onClick={() =>
                        void perform(async (active) => {
                          const cfg = await getTranslationModelConfig();
                          if (!active()) return;
                          const missing = missingTranslationSetting(cfg);
                          if (missing) {
                            setSetupHint(t(setupHints[missing]));
                            setConfirm("setup");
                            return;
                          }
                          setConfirm(cfg.baseUrl);
                        })
                      }
                    >
                      {t("翻译文本")}
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() =>
                      void perform(async (active) => {
                        const value = await clipboardOcr(
                          menu.id,
                          operation.current,
                        );
                        if (active()) setResult(value);
                      })
                    }
                  >
                    {t("识别图片文字")}
                  </button>
                )}
                <button onClick={() => setConfirm("delete")}>
                  {t("删除")}
                </button>
              </>
            )}
            {!busy && <button onClick={dismiss}>{t("返回")}</button>}
          </div>
        </div>
      )}
    </main>
  );
}

function MergeReview({
  ids,
  separator,
  splitBy,
  reorder,
  back,
  copy,
}: {
  ids: string[];
  separator: string;
  splitBy: (s: string) => void;
  reorder: (ids: string[]) => void;
  back: () => void;
  copy: (ids: string[]) => Promise<void>;
}) {
  const [rows, setRows] = useState<Map<string, [string, boolean]>>(new Map());
  const [error, report] = useState("");
  const [sending, send] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  const missing = ids.some((id) => !rows.has(id));
  useEffect(() => {
    if (!ids.length) {
      back();
      return;
    }
    if (!missing) return;
    let active = true;
    void invoke<[string, boolean][]>("merge_preview", { ids }).then(
      (data) => {
        if (active) setRows(new Map(ids.map((id, i) => [id, data[i]])));
      },
      (e) => {
        if (active) report(errorText(e));
      },
    );
    return () => {
      active = false;
    };
  }, [ids, missing]);
  const move = (i: number, by: number) => {
    const order = [...ids];
    [order[i], order[i + by]] = [order[i + by], order[i]];
    reorder(order);
  };
  const clipped = ids.some((id) => rows.get(id)?.[1]);
  return (
    <div className="quick-mask">
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t("合并预览")}
        className="quick-tools merge-review"
      >
        <header>
          <b>{t("合并预览")}</b>
          <Select
            aria-label={t("合并分隔符")}
            value={separator}
            onChange={(e) => splitBy(e.target.value)}
          >
            <option value={"\n"}>{t("换行")}</option>
            <option value=" ">{t("空格")}</option>
            <option value=", ">{t("逗号")}</option>
            <option value={"\n\n"}>{t("空行")}</option>
          </Select>
        </header>
        <ol>
          {ids.map((id, i) => (
            <li key={id}>
              <span>
                {i + 1}. {rows.get(id)?.[0].slice(0, 96)}
              </span>
              <button
                aria-label={t("上移第 {0} 条", i + 1)}
                disabled={!i || sending}
                onClick={() => move(i, -1)}
              >
                ↑
              </button>
              <button
                aria-label={t("下移第 {0} 条", i + 1)}
                disabled={i === ids.length - 1 || sending}
                onClick={() => move(i, 1)}
              >
                ↓
              </button>
            </li>
          ))}
        </ol>
        <textarea
          readOnly
          aria-label={t("合并结果")}
          value={ids
            .map((id) => {
              const row = rows.get(id);
              return row ? row[0] + (row[1] ? "…" : "") : "";
            })
            .join(separator)}
        />
        {clipped && <span>{t("长文本仅预览部分内容，复制时包含全文。")}</span>}
        {error && <span role="alert">{error}</span>}
        <button ref={first} onClick={back}>
          {t("返回")}
        </button>
        <button
          disabled={missing || sending || !ids.length}
          onClick={async () => {
            send(true);
            try {
              await copy(ids);
            } catch (e) {
              report(errorText(e));
            } finally {
              send(false);
            }
          }}
        >
          {t("合并复制")}
        </button>
      </section>
    </div>
  );
}
