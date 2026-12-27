import { errorText, t } from "./i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { activitySources, isTauri, listActivityPage } from "./tauri";
import { useAppEvent } from "./useAppEvent";
import type { ActivityPage, ActivityQuery, ActivityRecord } from "../types";

export function useHistoryPage(
  query: ActivityQuery,
  invalid: boolean,
  setPage: (page: number) => void,
) {
  const [activities, setActivities] = useState<ActivityRecord[]>([]);
  const [loadedQuery, setLoadedQuery] = useState<ActivityQuery>();
  const [sourcesReady, ready] = useState(false);
  const [sources, setSources] = useState<string[]>([]);
  const [sourceError, setSourceError] = useState("");
  const [counting, setCounting] = useState(false);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const cache = useRef<{ query: ActivityQuery; rows: ActivityRecord[] } | null>(
    null,
  );
  const sequence = useRef(0);
  const sourceSequence = useRef(0);
  const sourceTimer = useRef<number | undefined>(undefined);
  const pending = useRef(new Set<string>());
  const timer = useRef<number | undefined>(undefined);

  const loadSources = useCallback(async () => {
    clearTimeout(sourceTimer.current);
    const seq = ++sourceSequence.current;
    try {
      const names = await activitySources();
      if (seq === sourceSequence.current) {
        setSources(names);
        ready(true);
        setSourceError("");
      }
    } catch (e) {
      if (seq === sourceSequence.current)
        setSourceError(t("读取来源失败：") + errorText(e));
    }
  }, []);
  const loadActivities = useCallback(
    async (ids?: string[]) => {
      clearTimeout(timer.current);
      const request = ++sequence.current;
      setCounting(false);
      if (!ids) cache.current = null;
      else ids.forEach((id) => pending.current.add(id));
      if (invalid) {
        setActivities([]);
        setTotal(0);
        setLoading(false);
        setLoadError(t("开始日期不能晚于结束日期"));
        return;
      }
      const old =
        cache.current?.query === query ? cache.current.rows : undefined;
      // 直到最后一个请求成功前，所有尚未确认的变更都必须重新读取。
      const retained = old?.filter((row) => !pending.current.has(row.id));
      if (!old) setLoading(true);
      let completed = false;
      const assemble = (result: ActivityPage) => {
        const records = new Map(retained?.map((r) => [r.id, r]));
        for (const row of result.items) records.set(row.id, row);
        const rows =
          result.order?.map((id) => {
            const row = records.get(id);
            if (!row) throw Error(t("记录已变化，请刷新"));
            return row;
          }) ?? result.items;
        return rows;
      };
      try {
        const result = await listActivityPage({
          ...query,
          ...(retained?.length
            ? { retainedIds: retained.map((r) => r.id) }
            : {}),
          onPartial: (part) => {
            if (completed || request !== sequence.current) return;
            setActivities(assemble(part));
            setLoading(false);
            setCounting(true);
            setLoadError("");
            setTotal(part.total);
          },
        });
        if (request !== sequence.current) return;
        const rows = assemble(result);
        pending.current.clear();
        setLoadError("");
        setTotal(result.total);
        if (!rows.length && query.offset) {
          setPage(Math.max(1, Math.ceil(result.total / (query.limit ?? 20))));
          return;
        }
        cache.current = { query, rows };
        setLoadedQuery(query);
        setActivities(rows);
      } catch (e) {
        if (request === sequence.current) {
          cache.current = null;
          setLoadError(t("读取历史失败：") + errorText(e));
        }
      } finally {
        completed = true;
        if (request === sequence.current) {
          setCounting(false);
          setLoading(false);
        }
      }
    },
    [query, invalid, setPage],
  );

  useEffect(() => {
    if (!document.hidden) void loadActivities();
    return () => {
      sequence.current++;
      clearTimeout(timer.current);
    };
  }, [loadActivities]);
  useEffect(() => {
    if (!document.hidden) void loadSources();
    return () => {
      sourceSequence.current++;
      clearTimeout(sourceTimer.current);
    };
  }, [loadSources]);

  // 即使当前分区不展示新增记录，来源选项仍覆盖全部历史。
  const scheduleSources = () => {
    sourceSequence.current++;
    clearTimeout(sourceTimer.current);
    if (!document.hidden)
      sourceTimer.current = window.setTimeout(() => void loadSources(), 150);
  };
  const schedule = (id?: string) => {
    // 事件到达时立即作废旧请求，避免它在防抖期间清空尚未处理的 ID。
    sequence.current++;
    if (!id || document.hidden) {
      cache.current = null;
      pending.current.clear();
    } else pending.current.add(id);
    clearTimeout(timer.current);
    if (!document.hidden)
      timer.current = window.setTimeout(() => void loadActivities([]), 80);
  };
  useAppEvent<string[]>("history-deleted", () => {
    scheduleSources();
    schedule();
  });
  useAppEvent<string>("clipboard-updated", (id) => {
    scheduleSources();
    if (query.kind !== "capture") schedule(id);
  });
  useAppEvent<string | { id: string }>("capture-completed", (record) => {
    scheduleSources();
    if (query.kind !== "clipboard")
      schedule(typeof record === "string" ? record : record?.id);
  });
  useAppEvent<string>("ocr-updated", (id) => {
    if (query.kind !== "clipboard") schedule(id);
  });
  useEffect(() => {
    if (!isTauri()) return;
    const refresh = () => {
      schedule();
      scheduleSources();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [loadActivities]);
  // 收藏、删除等异步操作返回时，用户可能已经切换了筛选条件。
  const latestLoad = useRef(loadActivities);
  useEffect(() => {
    latestLoad.current = loadActivities;
  }, [loadActivities]);
  return {
    activities,
    loadedQuery,
    sources,
    sourcesReady,
    sourceError,
    loadSources,
    loading,
    loadError,
    total,
    counting,
    loadActivities: (ids?: string[]) => latestLoad.current(ids),
  };
}
