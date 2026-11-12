import {
  Clipboard,
  Crop,
  Heart,
  ListFilter,
  ScrollText,
  Settings,
} from "lucide-react";
import { useEffect, useState } from "react";
import { BrandLogo } from "./components/BrandLogo";
import { appInfo } from "./lib/tauri";
import { ActivityView } from "./pages/ActivityView";
import { LogsView } from "./pages/LogsView";
import { SettingsView } from "./pages/SettingsView";

type View =
  | "activity"
  | "screenshots"
  | "clipboard"
  | "favorites"
  | "logs"
  | "settings";

const primaryItems = [
  { id: "activity" as const, label: "全部活动", icon: ListFilter },
  { id: "screenshots" as const, label: "截图", icon: Crop },
  { id: "clipboard" as const, label: "剪贴板", icon: Clipboard },
  { id: "favorites" as const, label: "收藏", icon: Heart },
];

const toolItems = [
  { id: "logs" as const, label: "日志与诊断", icon: ScrollText },
  { id: "settings" as const, label: "设置", icon: Settings },
];

const titles: Record<View, string> = {
  activity: "全部活动",
  screenshots: "截图",
  clipboard: "剪贴板",
  favorites: "收藏",
  logs: "日志与诊断",
  settings: "设置",
};

export default function App() {
  const [view, setView] = useState<View>("activity");
  const [version, setVersion] = useState("");

  useEffect(() => {
    let disposed = false;
    void appInfo()
      .then((info) => {
        if (!disposed) {
          setVersion(info.version);
        }
      })
      .catch(() => {
        // Browser preview does not expose the native version command.
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) {
      return;
    }

    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      unlisten = await listen<string>("navigate", (event) => {
        if (event.payload in titles) {
          setView(event.payload as View);
        }
      });
    });

    return () => unlisten?.();
  }, []);

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <BrandLogo />
          <div>
            <strong>柯基盒</strong>
            <span>CorgiBox</span>
          </div>
        </div>

        <nav aria-label="主要导航">
          <p className="nav-label">内容</p>
          {primaryItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={view === id ? "active" : ""}
              aria-current={view === id ? "page" : undefined}
              onClick={() => setView(id)}
            >
              <Icon size={17} />
              {label}
            </button>
          ))}
          <p className="nav-label">工具</p>
          {toolItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={view === id ? "active" : ""}
              aria-current={view === id ? "page" : undefined}
              onClick={() => setView(id)}
            >
              <Icon size={17} />
              {label}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span className="status-dot" />
          <span>本机运行</span>
          {version && <small>v{version}</small>}
        </div>
      </aside>

      <section className="content">
        {view === "logs" ? (
          <LogsView />
        ) : view === "settings" ? (
          <SettingsView />
        ) : view === "clipboard" ? (
          <ActivityView title={titles[view]} kind="clipboard" />
        ) : view === "screenshots" ? (
          <ActivityView title={titles[view]} kind="capture" />
        ) : view === "favorites" ? (
          <ActivityView title={titles[view]} favoritesOnly />
        ) : (
          <ActivityView title={titles[view]} />
        )}
      </section>
    </main>
  );
}
