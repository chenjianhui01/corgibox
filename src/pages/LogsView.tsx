import { errorText, t, locale } from "../lib/i18n";
import { Pagination, usePageSize } from "../components/Pagination";
import { Select, FailureNotice } from "../components/Controls";
import {
  Download,
  FolderOpen,
  RefreshCcw,
  Search,
  ScrollText,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  confirmAction,
  exportDiagnostics,
  clearLogs,
  isTauri,
  openLogsFolder,
  readLogs,
  readLogPage,
  releaseLogQuery,
} from "../lib/tauri";
import type { LogEntry } from "../types";

interface LogsViewProps {
  initialLogs?: LogEntry[];
}

const modules = [
  ["all", "全部模块"],
  ["app", "应用"],
  ["activity", "历史记录"],
  ["settings", "设置"],
  ["keep-awake", "保持唤醒"],
  ["capture", "截图"],
  ["long_capture", "长截图"],
  ["gif_capture", "GIF 录制"],
  ["ocr", "OCR"],
  ["translation", "翻译"],
  ["model", "大模型"],
  ["clipboard", "剪贴板"],
  ["permission", "权限"],
  ["storage", "存储"],
];

export function LogsView({ initialLogs }: LogsViewProps) {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [moduleFilter, setModuleFilter] = useState("all");
  const [levelFilter, setLevelFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");

  const [known, setKnown] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [size, setSize] = usePageSize("log-page-size", 50);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [counting, setCounting] = useState(false);
  const [failure, setFailure] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [clearing, setClearing] = useState(false);
  const list = useRef<HTMLElement>(null);
  const session = useRef("");
  const request = useRef(0);
  // 切换每页条数只读取当前索引，不重新扫描文件。
  const sizeRef = useRef(size);
  const options = useMemo(() => {
    const extra = new Set([
      ...known,
      ...(initialLogs ?? []).map((entry) => entry.module),
    ]);
    if (moduleFilter !== "all") extra.add(moduleFilter);
    for (const [key] of modules) extra.delete(key);
    return modules.concat([...extra].sort().map((key) => [key, key]));
  }, [known, initialLogs, moduleFilter]);

  const local = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return initialLogs?.filter(
      (entry) =>
        (moduleFilter === "all" || entry.module === moduleFilter) &&
        (levelFilter === "all" || entry.level === levelFilter) &&
        (!keyword ||
          (entry.module + " " + entry.message).toLowerCase().includes(keyword)),
    );
  }, [initialLogs, levelFilter, moduleFilter, query]);
  const filteredLogs = local
    ? local.slice((page - 1) * size, page * size)
    : logs;

  function resetPage() {
    setPage(1);
    setStatus("");
    setFailure("");
    if (list.current) list.current.scrollTop = 0;
  }
  function restart() {
    resetPage();
    setRefresh((v) => v + 1);
  }

  useEffect(() => {
    if (initialLogs || !isTauri()) return;
    const seq = ++request.current;
    const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
    let started = false;
    let done = false;
    setBusy(true);
    setCounting(false);
    setLogs([]);
    setTotal(0);
    const timer = window.setTimeout(
      async () => {
        started = true;
        session.current = id;
        try {
          const result = await readLogs(
            id,
            sizeRef.current,
            {
              module: moduleFilter === "all" ? undefined : moduleFilter,
              level: levelFilter === "all" ? undefined : levelFilter,
              query: query.trim(),
            },
            (entries) => {
              if (done || seq !== request.current) return;
              setLogs(entries);
              setCounting(true);
            },
          );
          if (seq !== request.current) return;
          setLogs(result.entries);
          setKnown(result.modules);
          setTotal(result.total);
        } catch (e) {
          if (seq === request.current) {
            setLogs([]);
            setFailure(t("读取日志失败 · ") + errorText(e));
          }
        } finally {
          done = true;
          if (seq === request.current) {
            setBusy(false);
            setCounting(false);
          }
        }
      },
      query ? 150 : 0,
    );
    return () => {
      clearTimeout(timer);
      request.current++;
      session.current = "";
      if (started) void releaseLogQuery(id).catch(() => {});
    };
  }, [initialLogs, moduleFilter, levelFilter, query, refresh]);

  async function turn(next: number, nextSize = size) {
    if (busy || clearing) return;
    const seq = ++request.current;
    setFailure("");
    setStatus("");
    try {
      if (!local && total > 0) {
        setBusy(true);
        const entries = await readLogPage(session.current, next, nextSize);
        if (seq !== request.current) return;
        setLogs(entries);
      }
      if (nextSize !== size) {
        sizeRef.current = nextSize;
        setSize(nextSize);
      }
      setPage(next);
      if (list.current) list.current.scrollTop = 0;
    } catch (e) {
      if (seq === request.current) setFailure(t("翻页失败 · ") + errorText(e));
    } finally {
      if (seq === request.current) setBusy(false);
    }
  }

  const handleExport = async () => {
    try {
      const path = await exportDiagnostics();
      setStatus(t("诊断包已导出：{0}", path));
    } catch (error) {
      setStatus(t("导出失败：{0}", errorText(error)));
    }
  };

  const handleClear = async () => {
    try {
      if (
        !(await confirmAction(
          t("确认清空本地日志？此操作不会删除截图和剪贴板历史。"),
          t("清空日志"),
        ))
      ) {
        return;
      }
      setClearing(true);
      await clearLogs();
      setModuleFilter("all");
      setLevelFilter("all");
      setQuery("");
      setKnown([]);
      setLogs([]);
      setTotal(0);
      restart();
      setStatus(t("日志已清空"));
    } catch (error) {
      setStatus(t("清空失败：{0}", errorText(error)));
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="page logs-page">
      <header className="page-header">
        <div className="title-group">
          <p className="eyebrow">DIAGNOSTICS</p>
          <h1>{t("日志与诊断")}</h1>
          <p>{t("只记录模块、耗时和错误摘要，不记录正文与密钥。")}</p>
        </div>
        <div className="header-actions">
          <button
            data-setting="log-refresh"
            className="icon-text-button"
            disabled={clearing}
            onClick={restart}
          >
            <RefreshCcw size={16} />
            {t("刷新")}
          </button>
          <button
            data-setting="log-folder"
            className="icon-text-button"
            onClick={() =>
              void openLogsFolder().catch((e) =>
                setStatus(t("打开日志目录失败：") + errorText(e)),
              )
            }
          >
            <FolderOpen size={16} />
            {t("日志目录")}
          </button>
          <button
            data-setting="log-clear"
            className="icon-text-button"
            disabled={clearing}
            onClick={() => void handleClear()}
          >
            <Trash2 size={16} />
            {t("清空")}
          </button>
          <button
            data-setting="log-export"
            className="primary-button"
            onClick={() => void handleExport()}
          >
            <Download size={16} />
            {t("导出诊断包")}
          </button>
        </div>
      </header>

      <div className="filter-bar log-filters">
        <label data-setting="log-search" className="search-field">
          <Search size={16} />
          <span className="sr-only">{t("搜索日志")}</span>
          <input
            type="search"
            placeholder={t("搜索模块或日志内容")}
            value={query}
            onChange={(event) => {
              resetPage();
              setQuery(event.target.value);
            }}
          />
        </label>
        <label data-setting="log-module">
          <span>{t("按模块筛选")}</span>
          <Select
            className="icon-text-button"
            aria-label={t("按模块筛选")}
            value={moduleFilter}
            onChange={(event) => {
              resetPage();
              setModuleFilter(event.target.value);
            }}
          >
            {options.map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </Select>
        </label>
        <label data-setting="log-level">
          <span>{t("按级别筛选")}</span>
          <Select
            className="icon-text-button"
            aria-label={t("按级别筛选")}
            value={levelFilter}
            onChange={(event) => {
              resetPage();
              setLevelFilter(event.target.value);
            }}
          >
            <option value="all">{t("全部级别")}</option>
            <option value="info">{t("信息")}</option>
            <option value="warn">{t("警告")}</option>
            <option value="error">{t("错误")}</option>
          </Select>
        </label>
      </div>

      {status && <div className="inline-status">{status}</div>}

      {failure && <FailureNotice message={failure} retry={restart} />}
      <section
        ref={list}
        className="log-panel"
        aria-label={t("日志列表")}
        aria-busy={busy}
      >
        {filteredLogs.length === 0 ? (
          <div className="log-empty">
            <ScrollText size={24} />
            <strong>
              {busy
                ? t("正在查询日志…")
                : failure
                  ? t("暂时无法显示日志")
                  : t("没有匹配的日志")}
            </strong>
            {!busy && !failure && (
              <span>{t("调整筛选条件或刷新后重试。")}</span>
            )}
          </div>
        ) : (
          <ul>
            {filteredLogs.map((entry, index) => (
              <li
                key={`${entry.timestamp}-${index}`}
                className={`log-row ${entry.level}`}
              >
                <span className="log-level">{entry.level.toUpperCase()}</span>
                <time>
                  {new Date(entry.timestamp).toLocaleString(locale())}
                </time>
                <span className="log-module">{entry.module}</span>
                <span className="log-message">{entry.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Pagination
        label={t("日志分页")}
        settingId="log-pages"
        showTotal
        page={page}
        size={size}
        total={local?.length ?? total}
        counting={counting || (busy && !logs.length)}
        busy={busy || clearing}
        onPage={(next) => void turn(next)}
        onSize={(value) => void turn(1, value)}
      />
    </div>
  );
}
