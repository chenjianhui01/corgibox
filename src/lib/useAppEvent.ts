import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

export function useAppEvent<T>(name: string, handler: (payload: T) => void) {
  const callback = useRef(handler);
  callback.current = handler;
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const subscription = listen<T>(name, ({ payload }) =>
      callback.current(payload),
    );
    return () => {
      void subscription.then((stop) => stop());
    };
  }, [name]);
}
