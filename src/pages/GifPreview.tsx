import { ImagePreview } from "../components/ImagePreview";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm, save } from "@tauri-apps/plugin-dialog";
import { Copy, FileDown, RotateCcw } from "lucide-react";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import { errorText, t, useInterfaceLanguage } from "../lib/i18n";
import { saveCaptureCopyFromFile, startUnifiedCapture } from "../lib/tauri";
import { formatGifSize, type GifMeta } from "../lib/gif";
import "./gif.css";

interface Session {
  id: string;
  path: string;
  width: number;
  height: number;
  meta: GifMeta;
  temporary: boolean;
}

export function GifPreview() {
  useInterfaceLanguage();
  const [session, setSession] = useState<Session>();
  const [saved, setSaved] = useState(false);
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  useEffect(() => {
    void invoke<Session>("gif_session")
      .then(setSession)
      .catch((e) => setFailure(errorText(e)));
  }, []);
  const drag = useRef<{ x: number; y: number; started: boolean } | null>(null);
  const guard = useRef({ busy, temporary: true });
  guard.current = {
    busy,
    temporary: session ? session.temporary && !saved : !failure,
  };
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const listen = getCurrentWindow().onCloseRequested((event) => {
      if (guard.current.busy || guard.current.temporary) {
        event.preventDefault();
        if (!guard.current.busy) setClosing(true);
      }
    });
    return () => {
      void listen.then((stop) => stop());
    };
  }, []);
  const perform = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setFailure("");
    try {
      await task();
    } catch (e) {
      setFailure(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = (file: boolean) =>
    perform(async () => {
      await invoke("copy_gif", { file });
      setNotice(file ? t("已复制文件") : t("已复制 GIF"));
    });
  const saveAs = () =>
    perform(async () => {
      if (!session) return;
      const path = await save({
        defaultPath: session.id + ".gif",
        filters: [{ name: "GIF", extensions: ["gif"] }],
      });
      if (path) {
        await saveCaptureCopyFromFile(session.path, path);
        setSaved(true);
        setNotice(t("GIF 已保存"));
        if (closing) await getCurrentWindow().destroy();
      }
    });
  useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        if (closing) setClosing(false);
        else if (session?.temporary && !saved) setClosing(true);
        else void getCurrentWindow().close();
      }
      if (!event.metaKey || !session) return;
      if (event.key === "c") {
        event.preventDefault();
        void copy(false);
      }
      if (event.key === "s") {
        event.preventDefault();
        void saveAs();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <main className="gif-preview">
      <div className="gif-stage">
        {session && (
          <ImagePreview
            standalone
            path={session.path}
            gif={{ ...session.meta, ...session }}
            onCopy={() => void copy(false)}
          />
        )}
      </div>
      {session && (
        <div className="gif-meta">
          <b>GIF</b>
          {!session.temporary && (
            <button
              className="gif-drag"
              disabled={busy}
              onMouseDown={(e) => {
                if (e.button === 0) {
                  drag.current = { x: e.clientX, y: e.clientY, started: false };
                  e.preventDefault();
                }
              }}
              onMouseMove={(e) => {
                const start = drag.current;
                if (
                  !start ||
                  start.started ||
                  e.buttons !== 1 ||
                  busy ||
                  Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4
                )
                  return;
                start.started = true;
                void perform(() =>
                  invoke("gif_file_action", { id: session.id, action: "drag" }),
                );
              }}
              onClick={(e) => {
                if (!e.detail || !drag.current?.started)
                  void perform(() =>
                    invoke("gif_file_action", {
                      id: session.id,
                      action: "reveal",
                    }),
                  );
                drag.current = null;
              }}
            >
              {t("拖出文件或在 Finder 中显示")}
            </button>
          )}
          <span>
            {session.width} × {session.height}
          </span>
          <span>{(session.meta.duration / 1000).toFixed(1)} s</span>
          <span>≤ {session.meta.fps} FPS</span>
          <span>{formatGifSize(session.meta.bytes)}</span>
        </div>
      )}
      <div className="gif-result" role={failure ? "alert" : "status"}>
        {failure ||
          notice ||
          (session?.temporary && !saved
            ? t("未保存到历史，关闭后将删除临时文件")
            : "")}
      </div>
      {closing ? (
        <footer role="alert">
          <span>{t("要保存这次录制吗？关闭将删除临时文件。")}</span>
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() => setClosing(false)}
          >
            {t("继续查看")}
          </button>
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() => void perform(() => getCurrentWindow().destroy())}
          >
            {t("丢弃动图")}
          </button>
          <button
            className="primary-button"
            disabled={busy}
            onClick={() => void saveAs()}
          >
            {t("另存为")}
          </button>
        </footer>
      ) : (
        session && (
          <footer>
            <button
              disabled={busy}
              className="secondary-button"
              onClick={() =>
                void perform(async () => {
                  if (
                    session.temporary &&
                    !saved &&
                    !(await confirm(t("重录会丢弃这次未保存的动图，继续吗？")))
                  )
                    return;
                  await startUnifiedCapture("gif");
                  await getCurrentWindow().destroy();
                })
              }
            >
              <RotateCcw size={15} />
              {t("重录")}
            </button>
            <span style={{ flex: 1 }} />
            {!session.temporary && (
              <button
                disabled={busy}
                className="secondary-button"
                onClick={() => void copy(true)}
              >
                {t("复制文件")}
              </button>
            )}
            <button
              disabled={busy}
              className="secondary-button"
              onClick={() => void saveAs()}
            >
              <FileDown size={15} />
              {t("另存为")}
            </button>
            <button
              disabled={busy}
              className="primary-button"
              onClick={() => void copy(false)}
            >
              <Copy size={15} />
              {t("复制 GIF")}
            </button>
          </footer>
        )
      )}
    </main>
  );
}
