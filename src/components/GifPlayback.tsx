import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Play, Pause, RotateCcw } from "lucide-react";
import { t } from "../lib/i18n";
import { gifFrames, gifAutoplayLimit, type GifSource } from "../lib/gif";
import "./gifPlayback.css";

export default function GifPlayback({
  source,
  path,
  transform,
  panel,
}: {
  source: GifSource;
  path: string;
  transform: string;
  panel: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [native, setNative] = useState(false);
  const [playing, setPlaying] = useState(source.bytes <= gifAutoplayLimit);
  const [position, setPosition] = useState(0);
  const [hidden, setHidden] = useState(document.hidden);
  const [broken, setBroken] = useState(false);
  const playback = useRef({ playing, seek: 0, version: 0 });
  const toggle = () => {
    const p = playback.current;
    p.playing = !p.playing;
    setPlaying(p.playing);
  };
  const seek = (ms: number) => {
    const p = playback.current;
    p.seek = ms;
    p.version++;
    setPosition(ms);
  };
  useEffect(() => {
    const vis = () => setHidden(document.hidden);
    const key = (e: KeyboardEvent) => {
      if (
        !panel &&
        !e.isComposing &&
        e.key === " " &&
        !e.repeat &&
        !e.metaKey &&
        !e.altKey &&
        !e.ctrlKey &&
        !(e.target instanceof HTMLButtonElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        (!(e.target instanceof HTMLInputElement) || e.target.type === "range")
      ) {
        e.stopPropagation();
        e.preventDefault();
        toggle();
      }
    };
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("visibilitychange", vis);
      window.removeEventListener("keydown", key, true);
    };
  }, [panel]);
  const state = useRef<{ run: () => void } | undefined>(undefined);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    state.current?.run();
  }, [playing, revision]);
  useEffect(() => {
    const surface = canvas.current;
    if (!surface || native || hidden) return;
    if (!("__TAURI_INTERNALS__" in window) || !window.createImageBitmap) {
      setNative(true);
      return;
    }
    surface.width = source.width;
    surface.height = source.height;
    const ctx = surface.getContext("2d");
    if (!ctx) {
      setNative(true);
      return;
    }
    const p = playback.current;
    let disposed = false,
      timer = 0,
      working = false,
      time = 0,
      deadline = 0;
    let pausedAt = p.playing ? undefined : performance.now();
    // Keep the timeline moving through a single long still frame. Pausing
    // preserves the unplayed part of that frame, including after a seek.
    const clock = () => pausedAt ?? performance.now();
    const update = () => {
      if (disposed) return;
      const remaining = Math.max(0, deadline - clock());
      setPosition(Math.min(source.duration, Math.max(0, time - remaining)));
      if (p.playing)
        timer = window.setTimeout(
          remaining > 120 ? update : run,
          Math.max(1, Math.min(120, remaining)),
        );
    };
    let small: ArrayBuffer | undefined;
    const stream = () =>
      gifFrames(source, async (offset) => {
        if (disposed) throw Error("Closed");
        if (offset === 0 && small) return small;
        const result = await invoke<ArrayBuffer>("gif_chunk", {
          id: source.id,
          offset,
        });
        if (!offset && source.bytes <= 524288) small = result;
        return result;
      });
    let frames = stream();
    async function run() {
      if (working || disposed) return;
      clearTimeout(timer);
      working = true;
      let version = p.version;
      try {
        if (p.seek >= 0) {
          const target = Math.max(0, Math.min(source.duration - 1, p.seek));
          p.seek = -1;
          frames = stream();
          time = 0;
          deadline = clock() - target;
        }
        do {
          const next = await frames.next();
          if (disposed || version !== p.version) break;
          if (next.done) {
            if (!time) throw Error("Empty GIF");
            frames = stream();
            time = 0;
            deadline = clock();
            continue;
          }
          const frame = next.value;
          const image = await createImageBitmap(frame.blob);
          try {
            if (!disposed && version === p.version)
              ctx!.drawImage(image, frame.x, frame.y);
          } finally {
            image.close();
          }
          time += frame.delay;
          deadline += frame.delay;
          if (disposed || version !== p.version) break;
          if (deadline > clock() || time >= source.duration - 5) {
            update();
            break;
          }
        } while (!disposed);
      } catch {
        if (!disposed) setNative(true);
      } finally {
        working = false;
        if (!disposed && version !== p.version) void run();
      }
    }
    state.current = {
      run: () => {
        clearTimeout(timer);
        if (!p.playing && pausedAt === undefined) pausedAt = performance.now();
        if (p.playing && pausedAt !== undefined) {
          deadline += performance.now() - pausedAt;
          pausedAt = undefined;
        }
        if (p.seek >= 0) void run();
        else if (!working) update();
      },
    };
    p.seek = position;
    void run();
    return () => {
      disposed = true;
      clearTimeout(timer);
      state.current = undefined;
      surface.width = 1;
      surface.height = 1;
    };
  }, [source.id, hidden, native]);
  const jump = (ms: number) => {
    seek(ms);
    setRevision((n) => n + 1);
  };
  const seconds = (value: number) => (value / 1000).toFixed(1);
  return (
    <>
      {!hidden &&
        (native ? (
          broken ? (
            <p role="alert">{t("无法读取 GIF")}</p>
          ) : (
            <img
              alt={t("GIF 预览")}
              src={convertFileSrc(path)}
              style={{ transform }}
              onError={() => setBroken(true)}
            />
          )
        ) : (
          <canvas
            ref={canvas}
            width={source.width}
            height={source.height}
            style={{ transform }}
            aria-label={t("GIF 预览")}
          />
        ))}
      {!native && (
        <div
          className="gif-playback"
          onDoubleClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            title={playing ? t("暂停播放") : t("继续播放")}
            onClick={toggle}
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <button
            title={t("从头播放")}
            onClick={() => {
              jump(0);
              if (!playing) toggle();
            }}
          >
            <RotateCcw size={14} />
          </button>
          <span>{seconds(position)}</span>
          <input
            aria-label={t("播放进度")}
            min={0}
            max={Math.max(1, source.duration)}
            step={10}
            type="range"
            style={
              {
                "--range-progress":
                  Math.min(
                    100,
                    (position * 100) / Math.max(1, source.duration),
                  ) + "%",
              } as CSSProperties
            }
            value={position}
            onKeyDown={(e) => {
              if (e.key.startsWith("Arrow")) e.stopPropagation();
            }}
            onChange={(e) => jump(Number(e.target.value))}
          />
          <span>{seconds(source.duration)} s</span>
        </div>
      )}
    </>
  );
}
