(() => {
  const mode = new URLSearchParams(window.location.search).get("window");
  const className =
    mode === "editor"
      ? "editor-window"
      : mode === "capture-overlay-v2"
        ? "capture-overlay-v2-root"
        : mode === "pin"
          ? "pin-window-root"
          : mode === "ocr-result"
            ? "ocr-window-root"
            : mode === "capture-toast"
              ? "capture-toast-root"
              : "";
  if (className) {
    document.documentElement.classList.add(className);
  }
})();
