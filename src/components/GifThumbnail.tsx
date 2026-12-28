import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { ActivityRecord } from "../types";

import { gifAutoplayLimit } from "../lib/gif";
let stopActive: (() => void) | undefined;
export function GifThumbnail({
  item,
  poster,
  grid,
}: {
  item: ActivityRecord;
  poster: string;
  grid: boolean;
}) {
  const [playing, setPlaying] = useState(false);
  const release = useRef<() => void>(() => {});
  useEffect(() => () => release.current(), [item.id]);
  const start = () => {
    stopActive?.();
    if ((item.gif?.bytes ?? 0) > gifAutoplayLimit || document.hidden) return;
    const timer = window.setTimeout(() => setPlaying(true), 300);
    const stop = () => {
      clearTimeout(timer);
      document.removeEventListener("scroll", stop, true);
      window.removeEventListener("blur", stop);
      setPlaying(false);
      if (stopActive === stop) stopActive = undefined;
    };
    release.current = stopActive = stop;
    document.addEventListener("scroll", stop, true);
    window.addEventListener("blur", stop);
  };
  return (
    <span
      className="activity-thumb gif-thumb"
      onMouseEnter={start}
      onMouseLeave={() => release.current()}
    >
      {(poster || playing) && (
        <img
          loading="lazy"
          decoding="async"
          alt=""
          src={playing && item.path ? convertFileSrc(item.path) : poster}
        />
      )}
      <b>
        GIF
        {grid && item.gif
          ? " · " + (item.gif.duration / 1000).toFixed(1) + "s"
          : ""}
      </b>
    </span>
  );
}
