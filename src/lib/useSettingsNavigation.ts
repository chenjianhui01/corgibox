import { useState, useRef, useLayoutEffect } from "react";
import type { SettingTarget, SettingsTab } from "./settingsSearch";

export function useSettingsNavigation(
  tab: SettingsTab,
  active: boolean,
  changeTab: (tab: SettingsTab) => void,
) {
  const root = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<SettingTarget | null>(null);
  useLayoutEffect(() => {
    const page = root.current;
    if (!target || !page) return;
    if (!active || target.tab !== tab) {
      setTarget(null);
      return;
    }
    const content = page.closest(".content");
    if (target.id.startsWith("category-")) {
      if (content) content.scrollTop = 0;
      setTarget(null);
      return;
    }
    let node: HTMLElement | null = null;
    let timer: number | undefined;
    // 翻译和存储页面按需加载。只在等待目标渲染时观察当前设置页。
    const locate = () => {
      node = page.querySelector<HTMLElement>(
        '[data-setting="' + target.id + '"]',
      );
      if (!node) {
        if (page.querySelector(".settings-loading, .storage-loading")) return;
        observer.disconnect();
        setTarget(null);
        return;
      }
      observer.disconnect();
      node.scrollIntoView?.({ block: "center", inline: "nearest" });
      node.classList.add("setting-located");
      timer = window.setTimeout(() => setTarget(null), 2100);
    };
    const observer = new MutationObserver(locate);
    observer.observe(page, { subtree: true, childList: true });
    locate();
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      node?.classList.remove("setting-located");
    };
  }, [target, tab, active]);
  return {
    root,
    navigate: (next: SettingTarget) => {
      changeTab(next.tab);
      setTarget(next);
    },
  };
}
