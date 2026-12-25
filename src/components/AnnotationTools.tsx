import { t } from "../lib/i18n";
import { useEffect, useState, type CSSProperties } from "react";
import {
  ArrowUpRight,
  Blocks,
  Circle,
  Hand,
  Highlighter,
  Minus,
  MousePointer2,
  Pencil,
  Shield,
  Square,
  Type,
} from "lucide-react";
import type { EditorTool } from "../types";

const groups = [
  ["move", "select"],
  ["rect", "ellipse", "line", "arrow"],
  ["pen", "highlight", "text", "number"],
  ["mosaic", "redact"],
] as const;
const tools = {
  move: [Hand, "移动截图", "拖动画布可移动截图"],
  select: [MousePointer2, "选择标注", "点击标注对象进行选择，拖动可移动"],
  rect: [Square, "矩形", "拖动绘制矩形"],
  ellipse: [Circle, "椭圆", "拖动绘制椭圆，按住 Shift 画正圆"],
  line: [Minus, "直线", "拖动绘制直线，按住 Shift 锁定 45° 倍数方向"],
  arrow: [ArrowUpRight, "箭头", "拖动绘制箭头"],
  pen: [Pencil, "画笔", "拖动鼠标进行标注"],
  highlight: [Highlighter, "荧光笔", "拖动高亮文字或区域"],
  text: [Type, "文字", "点击输入文字"],
  number: [Circle, "自动序号", "点击放置序号，删除后自动重排"],
  mosaic: [Blocks, "马赛克", "拖动鼠标涂抹马赛克"],
  redact: [Shield, "实色遮挡", "拖动绘制不透明黑块，历史记录仍保留原图"],
} as const;

export function toolStatus(tool: EditorTool) {
  return t(tools[tool][2]);
}

const key = "corgibox.annotation.style.v1";
const defaults = {
  color: "#ff3b30",
  highlight: "#ffdc32",
  lineWidth: 4,
  fontSize: 32,
};
type Style = typeof defaults;

function readStyle(): Style {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    const validColor = (value: unknown, fallback: string) =>
      typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
        ? value
        : fallback;
    return {
      color: validColor(stored.color, defaults.color),
      highlight: validColor(stored.highlight, defaults.highlight),
      lineWidth:
        Number.isInteger(stored.lineWidth) &&
        stored.lineWidth >= 2 &&
        stored.lineWidth <= 12
          ? stored.lineWidth
          : defaults.lineWidth,
      fontSize:
        Number.isInteger(stored.fontSize) &&
        stored.fontSize >= 12 &&
        stored.fontSize <= 96
          ? stored.fontSize
          : defaults.fontSize,
    };
  } catch {
    return defaults;
  }
}

export function useAnnotationStyle(tool: EditorTool) {
  const [style, setStyle] = useState(readStyle);
  useEffect(() => {
    const sync = () => setStyle(readStyle());
    const changed = (e: StorageEvent) => {
      if (e.key === key || e.key === null) sync();
    };
    window.addEventListener("storage", changed);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("focus", sync);
    };
  }, []);
  const update = (patch: Partial<Style>) => {
    const next = { ...style, ...patch };
    setStyle(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // 存储不可用时本轮编辑仍可调整样式。
    }
  };
  return {
    color:
      tool === "highlight"
        ? style.highlight
        : tool === "redact"
          ? "#000000"
          : style.color,
    lineWidth: style.lineWidth,
    fontSize: style.fontSize,
    update,
  };
}

interface Props {
  tool: EditorTool;
  onSelect: (tool: EditorTool) => void;
  style: ReturnType<typeof useAnnotationStyle>;
  disabled?: boolean;
  overlay?: boolean;
}

export function AnnotationTools({
  tool,
  onSelect,
  style,
  disabled,
  overlay,
}: Props) {
  const text = tool === "text";
  const value = text ? style.fontSize : style.lineWidth;
  const [min, max] = text ? [12, 96] : [2, 12];
  const label = text
    ? t("字号")
    : tool === "mosaic"
      ? t("范围")
      : tool === "number"
        ? t("大小")
        : t("粗细");
  const progress = (((value - min) / (max - min)) * 100).toFixed(1) + "%";
  return (
    <>
      <div className="editor-tools" role="group" aria-label={t("标注工具")}>
        {groups.map((group) => (
          <div className="annotation-group" key={group[0]}>
            {group.map((id) => {
              if (overlay && id === "move") return null;
              const [Icon, label] = tools[id];
              const name = t(label);
              return (
                <button
                  key={id}
                  type="button"
                  aria-label={name}
                  aria-pressed={tool === id}
                  className={tool === id ? "active" : ""}
                  disabled={disabled}
                  data-tooltip={
                    id === "line" || id === "ellipse"
                      ? name + t(" · Shift 约束")
                      : name
                  }
                  onClick={() => onSelect(id)}
                >
                  {id === "number" ? (
                    <span className="annotation-number-icon" aria-hidden="true">
                      1
                    </span>
                  ) : (
                    <Icon size={17} />
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {tool !== "move" && tool !== "select" && (
        <div className="editor-properties">
          {tool === "redact" ? (
            <span className="annotation-redact-note">
              <i />
              {overlay ? t("不透明黑块") : t("历史保留原图")}
            </span>
          ) : (
            <>
              {tool !== "mosaic" && (
                <label data-tooltip={t("标注颜色")}>
                  <input
                    type="color"
                    aria-label={t("颜色")}
                    value={style.color}
                    disabled={disabled}
                    onChange={(e) =>
                      style.update(
                        tool === "highlight"
                          ? { highlight: e.target.value }
                          : { color: e.target.value },
                      )
                    }
                  />
                </label>
              )}
              <label
                className={text ? "editor-font-size" : "editor-line-width"}
              >
                {label}
                <span className="editor-range-control">
                  {!text && (
                    <span
                      className="editor-line-weight-icon thin"
                      data-line-weight="thin"
                      aria-hidden="true"
                    />
                  )}
                  <input
                    type="range"
                    aria-label={label}
                    min={min}
                    max={max}
                    step={text ? 2 : 1}
                    value={value}
                    disabled={disabled}
                    style={{ "--range-progress": progress } as CSSProperties}
                    onChange={(e) =>
                      style.update(
                        text
                          ? { fontSize: Number(e.target.value) }
                          : { lineWidth: Number(e.target.value) },
                      )
                    }
                  />
                  {!text && (
                    <span
                      className="editor-line-weight-icon thick"
                      data-line-weight="thick"
                      aria-hidden="true"
                    />
                  )}
                </span>
                <output>
                  {value}
                  {text ? "px" : ""}
                </output>
              </label>
            </>
          )}
        </div>
      )}
    </>
  );
}
