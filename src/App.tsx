import { useMonitor } from "./lib/monitor";
import { t, useInterfaceLanguage } from "./lib/i18n";
import {
  ArrowUpCircle,
  Clipboard,
  ClipboardList,
  Crop,
  Heart,
  History,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Settings,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAutomaticUpdates } from "./lib/updates";
import { BrandLogo } from "./components/BrandLogo";
import {
  getAppSettings,
  showWindow,
  toggleClipboardMonitor,
} from "./lib/tauri";
import { useAppEvent } from "./lib/useAppEvent";
import { ActivityView, type HistoryPosition } from "./pages/ActivityView";
import { SettingsView, type SettingsTab } from "./pages/SettingsView";

const sections = [
  { id: "activity", label: "全部记录", icon: History },
  { id: "screenshots", label: "截图", icon: Crop },
  { id: "clipboard", label: "剪贴板", icon: Clipboard },
  { id: "favorites", label: "收藏", icon: Heart },
] as const;
type View = (typeof sections)[number]["id"] | "settings";

export default function App() {
  const language = useInterfaceLanguage();
  const positions = useRef(new Map<string, HistoryPosition>());
  const updateVersion = useAutomaticUpdates();
  const [view, setView] = useState<View>(
    () =>
      sections.find((item) => item.id === localStorage.getItem("last-section"))
        ?.id ?? "activity",
  );
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem("sidebar") === "compact",
  );
  const [awakeVisit, setAwakeVisit] = useState<{ kind: "custom" | "until" }>();
  const [translationVisit, setTranslationVisit] = useState(0);
  const [tab, setTab] = useState<SettingsTab>("general");
  const [paused, setPaused] = useState<boolean | null>(null);
  const monitor = useMonitor(paused);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [visited, setVisited] = useState(false);
  const current = sections.find((item) => item.id === view);
  useEffect(() => {
    void getAppSettings()
      .then((next) => setPaused((p) => p ?? next.clipboardPaused))
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (view === "settings") setVisited(true);
    else localStorage.setItem("last-section", view);
    document.querySelector(".content")?.scrollTo?.(0, 0);
  }, [view, tab]);
  useAppEvent<boolean>("clipboard-paused", setPaused);
  useAppEvent("review-settings", () => setView("settings"));
  useAppEvent<string>("navigate", (page) => {
    if (page === "awake-custom" || page === "awake-until") {
      setAwakeVisit({ kind: page === "awake-until" ? "until" : "custom" });
      setTab("awake");
      setView("settings");
      return;
    }
    if (
      page === "logs" ||
      page === "about" ||
      page === "settings" ||
      page === "translation"
    ) {
      if (page === "translation") setTranslationVisit((n) => n + 1);
      setTab(page === "settings" ? "general" : page);
      setView("settings");
    } else if (sections.some(({ id }) => id === page)) setView(page as View);
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey && event.key === "," && !event.defaultPrevented) {
        event.preventDefault();
        setView("settings");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const toggle = async () => {
    setBusy(true);
    setError("");
    try {
      setPaused(await toggleClipboardMonitor());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const collapseLabel = collapsed ? t("展开侧栏") : t("收起侧栏");
  const monitorLabel =
    monitor.health === "disabled"
      ? t("未启用监听")
      : paused
        ? t("恢复剪贴板监听")
        : t("暂停剪贴板监听");
  return (
    <main className={collapsed ? "app-shell compact" : "app-shell"}>
      <aside className="sidebar">
        <div className="brand">
          {!collapsed && (
            <>
              <BrandLogo />
              <div>
                <strong>{t("柯基盒")}</strong>
                {language !== "en" && <span>CorgiBox</span>}
              </div>
            </>
          )}
          <button
            aria-label={collapseLabel}
            title={collapseLabel}
            onClick={() => {
              localStorage.setItem("sidebar", collapsed ? "wide" : "compact");
              setCollapsed(!collapsed);
            }}
          >
            {collapsed ? (
              <PanelLeftOpen size={16} />
            ) : (
              <PanelLeftClose size={16} />
            )}
          </button>
        </div>
        <nav aria-label={t("主要导航")}>
          {sections.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={view === id ? "active" : ""}
              aria-current={view === id ? "page" : undefined}
              aria-label={t(label)}
              title={t(label)}
              onClick={() => setView(id)}
            >
              <Icon size={17} />
              {!collapsed && t(label)}
            </button>
          ))}
        </nav>
        <nav className="sidebar-tools" aria-label={t("常用操作")}>
          <button
            aria-label={t("剪贴板快速面板")}
            title={t("剪贴板快速面板")}
            onClick={() =>
              void showWindow("quick-panel").catch((e) => setError(String(e)))
            }
          >
            <ClipboardList size={17} />
            {!collapsed && t("快速面板")}
          </button>
          {updateVersion && (
            <button
              className="update-link"
              title={t("发现新版本 v{0}", updateVersion)}
              aria-label={t("查看新版本 v{0}", updateVersion)}
              onClick={() => {
                setTab("about");
                setView("settings");
              }}
            >
              <ArrowUpCircle size={17} />
              {!collapsed && t("发现新版本")}
            </button>
          )}
          <button
            aria-label={t("设置")}
            title={t("设置 ⌘,")}
            className={view === "settings" ? "active" : ""}
            onClick={() => setView("settings")}
          >
            <Settings size={17} />
            {!collapsed && t("设置")}
          </button>
          <button
            className="monitor-toggle"
            aria-label={monitorLabel}
            title={monitorLabel}
            disabled={busy || paused === null || monitor.health === "disabled"}
            data-health={monitor.health}
            onClick={() => void toggle()}
          >
            <i className={paused ? "status-dot paused" : "status-dot"} />
            {!collapsed && (
              <>
                {paused === null ? t("读取状态中") : monitor.message}
                {paused ? <Play size={13} /> : <Pause size={13} />}
              </>
            )}
          </button>
          {monitor.recovered && !collapsed && (
            <small role="alert">
              {t("启动时设置读取异常，已暂停监听与自动清理。请核对隐私设置。")}
            </small>
          )}
          {error && (
            <small role="alert" onClick={() => setError("")}>
              {error}
            </small>
          )}
        </nav>
      </aside>
      <section className="content">
        {current && (
          <ActivityView
            key={view}
            positions={positions.current}
            title={t(current.label)}
            kind={
              view === "screenshots"
                ? "capture"
                : view === "clipboard"
                  ? "clipboard"
                  : undefined
            }
            favoritesOnly={view === "favorites"}
            onBrowseAll={() => setView("activity")}
          />
        )}
        {(visited || !current) && (
          <div hidden={!!current}>
            <SettingsView
              awakeVisit={awakeVisit}
              translationVisit={translationVisit}
              tab={tab}
              onTabChange={setTab}
              active={!current}
            />
          </div>
        )}
      </section>
    </main>
  );
}
