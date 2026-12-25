import { t } from "../lib/i18n";
import { emit, listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { imagePixel, windowAt, type Point } from "../lib/captureSelection";
import {
  copyOverlayColor,
  overlayPointer,
  sampleOverlayPixels,
  type OverlayPointer,
  type UnifiedCaptureOverlayPayload,
} from "../lib/tauri";
import type { WindowPickerWindow } from "../types";

const width = 17;
const height = 13;
const center = Math.floor((width * height) / 2) * 4;
const assistEvent = "capture-overlay-v2-assist";
type AssistKey = { id: string; pick?: OverlayPointer; option?: boolean };
type Color = { hex: string; rgb: string };
type Props = {
  payload: UnifiedCaptureOverlayPayload;
  frame: HTMLImageElement | null;
  frameReady: boolean;
  candidates: WindowPickerWindow[];
  dragging: boolean;
};

function colorAtCenter(bytes: Uint8ClampedArray): Color {
  if (bytes.length !== width * height * 4 || !bytes[center + 3])
    throw new Error(t("无效像素"));
  const rgb = Array.from(bytes.slice(center, center + 3));
  return {
    hex:
      "#" +
      rgb
        .map((value) => value.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase(),
    rgb: rgb.join(", "),
  };
}

async function readTile(
  payload: UnifiedCaptureOverlayPayload,
  frame: HTMLImageElement,
  pixel: Point,
  scratch: HTMLCanvasElement | null,
) {
  if (payload.memoryBacked) {
    const raw = await sampleOverlayPixels(payload.id, payload.displayId, {
      ...pixel,
      width,
      height,
    });
    return Uint8ClampedArray.from(atob(raw), (char) => char.charCodeAt(0));
  }
  // 大屏回退路径只读取已加载的无损 PNG，不从 JPEG 预览取色。
  const context = scratch?.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error(t("无法读取像素"));
  context.clearRect(0, 0, width, height);
  context.drawImage(
    frame,
    Math.floor(width / 2) - pixel.x,
    Math.floor(height / 2) - pixel.y,
  );
  return context.getImageData(0, 0, width, height).data;
}

export function CaptureAssist({
  payload,
  frame,
  frameReady,
  candidates,
  dragging,
}: Props) {
  const [point, setPoint] = useState<Point | null>(null);
  const [coords, setCoords] = useState<Point | null>(null);
  const [option, setOption] = useState(false);
  const [color, setColor] = useState<Color | null>(null);
  const [failure, setFailure] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const { id, displayId } = payload;
  const lastPoint = useRef<Point | null>(null);
  const drag = useRef(dragging);
  drag.current = dragging;

  useEffect(() => {
    let disposed = false;
    let moved = false;
    let raf = 0;
    let reading = false;
    let copying = false;
    let previous: Point | null = null;
    const scratch =
      !payload.memoryBacked && frameReady
        ? document.createElement("canvas")
        : null;
    if (scratch) {
      scratch.width = width;
      scratch.height = height;
    }
    const sample = (p: Point) => {
      if (!frame) throw new Error(t("无损原图未就绪"));
      return readTile(payload, frame, p, scratch);
    };
    const toPixel = (p: Point) =>
      imagePixel(
        p,
        payload,
        frame?.naturalWidth || Math.round(payload.logicalWidth * payload.scale),
        frame?.naturalHeight ||
          Math.round(payload.logicalHeight * payload.scale),
      );

    // 一帧最多一次取样。前一次尚未完成时只保留最新坐标，不积压鼠标事件。
    const schedule = () => {
      if (!disposed && !raf) raf = requestAnimationFrame(update);
    };
    const update = async () => {
      raf = 0;
      const p = lastPoint.current;
      setPoint(p);
      if (!p) return;
      const pixel = toPixel(p);
      setCoords(pixel);
      if (!frameReady || !frame || reading) return;
      if (previous?.x === pixel.x && previous.y === pixel.y) return;
      previous = pixel;
      reading = true;
      try {
        const data = await sample(pixel);
        if (disposed || !lastPoint.current) return;
        const next = colorAtCenter(data);
        const ctx = canvas.current?.getContext("2d");
        if (ctx) ctx.putImageData(new ImageData(data, width, height), 0, 0);
        setColor(next);
        setFailure("");
      } catch {
        if (!disposed) {
          setFailure(t("无法读取原图"));
          setColor(null);
        }
      } finally {
        reading = false;
        if (lastPoint.current !== p) schedule();
      }
    };
    const move = (e: PointerEvent) => {
      moved = true;
      lastPoint.current = {
        x: Math.max(0, Math.min(payload.logicalWidth, e.clientX)),
        y: Math.max(0, Math.min(payload.logicalHeight, e.clientY)),
      };
      setOption(e.altKey);
      schedule();
    };
    const leave = () => {
      moved = true;
      if (drag.current) return;
      lastPoint.current = null;
      previous = null;
      setColor(null);
      schedule();
    };
    const apply = async (key: AssistKey) => {
      if (disposed || key.id !== id) return;
      if (key.option !== undefined) setOption(key.option);
      if (
        !key.pick ||
        key.pick.displayId !== displayId ||
        copying ||
        drag.current
      )
        return;
      if (!frameReady || !frame) {
        setFailure(t("等待无损原图"));
        return;
      }
      copying = true;
      try {
        // 按键时重新读取该位置，避免快速移动后复制上一帧的颜色。
        const data = await sample(toPixel(key.pick));
        if (!disposed && !drag.current)
          await copyOverlayColor(id, colorAtCenter(data).hex);
      } catch {
        if (!disposed) setFailure(t("取色失败，请重试"));
      } finally {
        copying = false;
      }
    };
    const keydown = async (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (e.key === "Alt") {
        setOption(true);
        void emit(assistEvent, { id, option: true });
        return;
      }
      if (
        drag.current ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        e.key.toLowerCase() !== "c"
      )
        return;
      e.preventDefault();
      try {
        const pick = await overlayPointer(id);
        if (disposed || !pick) return;
        if (pick.displayId === displayId) await apply({ id, pick });
        else await emit(assistEvent, { id, pick });
      } catch {
        if (!disposed) setFailure(t("取色失败，请重试"));
      }
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.key !== "Alt") return;
      setOption(false);
      void emit(assistEvent, { id, option: false });
    };
    const subscription = listen<AssistKey>(
      assistEvent,
      (e) => void apply(e.payload),
    );
    window.addEventListener("pointermove", move);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);
    void overlayPointer(id)
      .then((p) => {
        if (disposed || moved) return;
        lastPoint.current =
          p?.displayId === displayId ? { x: p.x, y: p.y } : null;
        schedule();
      })
      .catch(() => {});
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      void subscription.then((unlisten) => unlisten());
    };
  }, [payload, frame, frameReady, id, displayId]);

  const snap =
    point && !dragging && !option ? windowAt(candidates, point) : null;
  const place = (n: number, size: number, limit: number) =>
    n + 22 + size < limit ? n + 18 : Math.max(4, n - size - 18);
  return (
    <div className="capture-assist" hidden={!point}>
      {snap && (
        <div
          className="capture-snap"
          style={{
            left: snap.x,
            top: snap.y,
            width: snap.width,
            height: snap.height,
          }}
        >
          <span style={{ top: snap.y < 28 ? 4 : -26 }}>
            {snap.ownerName}
            {snap.title && snap.title !== snap.ownerName
              ? " · " + snap.title
              : ""}{" "}
            {t("· 单击选中　⌥ 暂停吸附")}
          </span>
        </div>
      )}
      <div className="capture-guide vertical" style={{ left: point?.x }} />
      <div className="capture-guide horizontal" style={{ top: point?.y }} />
      <div
        className="capture-loupe"
        style={{
          left: place(point?.x ?? 0, 174, payload.logicalWidth),
          top: place(point?.y ?? 0, 180, payload.logicalHeight),
        }}
      >
        <div className="capture-pixels">
          <canvas ref={canvas} width={width} height={height} hidden={!color} />
        </div>
        <div className="capture-coordinates">
          <span>X {coords?.x}</span>
          <span>Y {coords?.y}</span>
          <span>8×</span>
        </div>
        {failure || !color ? (
          <div>{failure || t("正在取色…")}</div>
        ) : (
          <>
            <div className="capture-color">
              <i style={{ backgroundColor: color.hex }} />
              {color.hex}
              {!dragging && <span>{t("C 复制")}</span>}
            </div>
            <div className="capture-rgb">RGB {color.rgb}</div>
          </>
        )}
      </div>
    </div>
  );
}
