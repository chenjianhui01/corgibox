import {
  Download,
  FolderOpen,
  RefreshCcw,
  Search,
  ScrollText,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  confirmAction,
  exportDiagnostics,
  clearLogs,
  isTauri,
  openLogsFolder,
  readLogs,
} from "../lib/tauri";
import type { LogEntry } from "../types";

interface LogsViewProps {
  initialLogs?: LogEntry[];
}

const modules = [
  ["all", "全部模块"],
  ["capture", "截图"],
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

  const loadLogs = async () => {
    if (!isTauri()) {
      return;
    }
    try {
      setLogs(await readLogs());
      setStatus("日志已刷新");
    } catch (error) {
      setStatus(`刷新失败：${String(error)}`);
    }
  };

  useEffect(() => {
    if (initialLogs) {
      return;
    }
    void loadLogs();
  }, [initialLogs]);

  const filteredLogs = useMemo(
    () =>
      logs.filter((entry) => {
        const matchesModule =
          moduleFilter === "all" || entry.module === moduleFilter;
        const matchesLevel =
          levelFilter === "all" || entry.level === levelFilter;
        const normalizedQuery = query.trim().toLocaleLowerCase();
        const matchesQuery =
          !normalizedQuery ||
          `${entry.module} ${entry.message}`
            .toLocaleLowerCase()
            .includes(normalizedQuery);
        return matchesModule && matchesLevel && matchesQuery;
      }),
    [levelFilter, logs, moduleFilter, query],
  );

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
          <button className="icon-text-button" onClick={() => void openLogsFolder()}>
            <FolderOpen size={16} />
            日志目录
          </button>
          <button className="icon-text-button" onClick={() => void handleClear()}>
            <Trash2 size={16} />
            清空
          </button>
          <button className="primary-button" onClick={() => void handleExport()}>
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
          <select
            aria-label="按模块筛选"
            value={moduleFilter}
            onChange={(event) => setModuleFilter(event.target.value)}
          >
            {modules.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>按级别筛选</span>
          <select
            aria-label="按级别筛选"
            value={levelFilter}
            onChange={(event) => setLevelFilter(event.target.value)}
          >
            <option value="all">全部级别</option>
            <option value="info">信息</option>
            <option value="warn">警告</option>
            <option value="error">错误</option>
          </select>
        </label>
      </div>

      {status && <div className="inline-status">{status}</div>}

      <section className="log-panel" aria-label="日志列表">
        {filteredLogs.length === 0 ? (
          <div className="log-empty">
            <ScrollText size={24} />
            <strong>没有匹配的日志</strong>
            <span>调整筛选条件或刷新后重试。</span>
          </div>
        ) : (
          <ul>
            {filteredLogs.map((entry, index) => (
              <li key={`${entry.timestamp}-${index}`} className={`log-row ${entry.level}`}>
                <span className="log-level">{entry.level.toUpperCase()}</span>
                <time>{new Date(entry.timestamp).toLocaleString("zh-CN")}</time>
                <span className="log-module">{entry.module}</span>
                <span className="log-message">{entry.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
