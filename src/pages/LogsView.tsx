import {
  ChevronDown,
  Download,
  FolderOpen,
  RefreshCcw,
  Search,
  ScrollText,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  confirmAction,
  exportDiagnostics,
  clearLogs,
  isTauri,
  openLogsFolder,
  readLogs,
  type LogCursor,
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
  ["capture", "截图"],
  ["long_capture", "长截图"],
  ["ocr", "OCR"],
  ["translation", "翻译"],
  ["model", "大模型"],
  ["clipboard", "剪贴板"],
  ["permission", "权限"],
  ["storage", "存储"],
];

export function LogsView({ initialLogs }: LogsViewProps) {
  const [logs, setLogs] = useState<LogEntry[]>(initialLogs ?? []);
  const [moduleFilter, setModuleFilter] = useState("all");
  const [levelFilter, setLevelFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");

  const [known, setKnown] = useState<string[]>([]);
  const [next, setNext] = useState<LogCursor | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const options = useMemo(() => {
    const extra = new Set([...known, ...logs.map((entry) => entry.module)]);
    for (const [key] of modules) extra.delete(key);
    return modules.concat([...extra].sort().map((key) => [key, key]));
  }, [known, logs]);

  const loadLogs = useCallback(
    async (cursor?: LogCursor) => {
      if (!isTauri() || initialLogs) return;
      const id = ++request.current;
      setBusy(true);
      try {
        const result = await readLogs({
          module: moduleFilter === "all" ? undefined : moduleFilter,
          level: levelFilter === "all" ? undefined : levelFilter,
          query: query.trim(),
          cursor,
        });
        if (id !== request.current) return;
        setLogs((previous) =>
          cursor ? [...previous, ...result.entries] : result.entries,
        );
        setKnown((previous) => [...new Set([...previous, ...result.modules])]);
        setNext(result.next);
        setStatus("");
      } catch (error) {
        if (id === request.current) setStatus("刷新失败 · " + String(error));
      } finally {
        if (id === request.current) setBusy(false);
      }
    },
    [moduleFilter, levelFilter, query, initialLogs],
  );

  useEffect(() => {
    if (initialLogs || !isTauri()) return;
    setNext(null);
    setBusy(true);
    const timer = window.setTimeout(() => void loadLogs(), query ? 150 : 0);
    return () => {
      clearTimeout(timer);
      request.current++;
    };
  }, [initialLogs, loadLogs, query]);

  const filteredLogs = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return logs.filter(
      (entry) =>
        (moduleFilter === "all" || entry.module === moduleFilter) &&
        (levelFilter === "all" || entry.level === levelFilter) &&
        (!keyword ||
          (entry.module + " " + entry.message).toLowerCase().includes(keyword)),
    );
  }, [levelFilter, logs, moduleFilter, query]);

  const handleExport = async () => {
    try {
      const path = await exportDiagnostics();
      setStatus(`诊断包已导出：${path}`);
    } catch (error) {
      setStatus(`导出失败：${String(error)}`);
    }
  };

  const handleClear = async () => {
    if (
      !(await confirmAction(
        "确认清空本地日志？此操作不会删除截图和剪贴板历史。",
        "清空日志",
      ))
    ) {
      return;
    }
    try {
      await clearLogs();
      request.current++;
      setBusy(false);
      setNext(null);
      setLogs([]);
      setStatus("日志已清空");
    } catch (error) {
      setStatus(`清空失败：${String(error)}`);
    }
  };

  return (
    <div className="page">
      <header className="page-header">
        <div className="title-group">
          <p className="eyebrow">DIAGNOSTICS</p>
          <h1>日志与诊断</h1>
          <p>只记录模块、耗时和错误摘要，不记录正文与密钥。</p>
        </div>
        <div className="header-actions">
          <button className="icon-text-button" onClick={() => void loadLogs()}>
            <RefreshCcw size={16} />
            刷新
          </button>
          <button
            className="icon-text-button"
            onClick={() => void openLogsFolder()}
          >
            <FolderOpen size={16} />
            日志目录
          </button>
          <button
            className="icon-text-button"
            onClick={() => void handleClear()}
          >
            <Trash2 size={16} />
            清空
          </button>
          <button
            className="primary-button"
            onClick={() => void handleExport()}
          >
            <Download size={16} />
            导出诊断包
          </button>
        </div>
      </header>

      <div className="filter-bar log-filters">
        <label className="search-field">
          <Search size={16} />
          <span className="sr-only">搜索日志</span>
          <input
            type="search"
            placeholder="搜索模块或日志内容"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label>
          <span>按模块筛选</span>
          <span className="settings-select">
            <select
              className="icon-text-button"
              aria-label="按模块筛选"
              value={moduleFilter}
              onChange={(event) => setModuleFilter(event.target.value)}
            >
              {options.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </span>
        </label>
        <label>
          <span>按级别筛选</span>
          <span className="settings-select">
            <select
              className="icon-text-button"
              aria-label="按级别筛选"
              value={levelFilter}
              onChange={(event) => setLevelFilter(event.target.value)}
            >
              <option value="all">全部级别</option>
              <option value="info">信息</option>
              <option value="warn">警告</option>
              <option value="error">错误</option>
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </span>
        </label>
      </div>

      {status && <div className="inline-status">{status}</div>}

      <section className="log-panel" aria-label="日志列表" aria-busy={busy}>
        {filteredLogs.length === 0 ? (
          <div className="log-empty">
            <ScrollText size={24} />
            <strong>{busy ? "正在查询日志…" : "没有匹配的日志"}</strong>
            {!busy && <span>调整筛选条件或刷新后重试。</span>}
          </div>
        ) : (
          <ul>
            {filteredLogs.map((entry, index) => (
              <li
                key={`${entry.timestamp}-${index}`}
                className={`log-row ${entry.level}`}
              >
                <span className="log-level">{entry.level.toUpperCase()}</span>
                <time>{new Date(entry.timestamp).toLocaleString("zh-CN")}</time>
                <span className="log-module">{entry.module}</span>
                <span className="log-message">{entry.message}</span>
              </li>
            ))}
          </ul>
        )}
        {next && (
          <div className="log-more">
            <button
              className="icon-text-button"
              disabled={busy}
              onClick={() => void loadLogs(next)}
            >
              {busy ? "正在加载…" : "加载更多日志"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
