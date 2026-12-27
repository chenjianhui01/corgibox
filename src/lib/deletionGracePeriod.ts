import { t } from "./i18n";

// Only retain a count. The database and files stay intact until the user commits.
export function deletionGracePeriod(count: number): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "delete-grace";
    const text = document.createElement("span");
    const undo = document.createElement("button");
    const now = document.createElement("button");
    undo.textContent = t("撤销");
    now.textContent = t("立即删除");
    dialog.append(text, undo, now);
    let seconds = 10;
    const render = () => {
      text.textContent = t("{0} 秒后删除 {1} 条记录", seconds, count);
    };
    const cancel = () => finish(false);
    function finish(commit: boolean) {
      clearInterval(timer);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
      dialog.close();
      dialog.remove();
      resolve(commit);
    }
    const timer = window.setInterval(() => {
      if (--seconds <= 0) finish(true);
      else render();
    }, 1000);
    undo.onclick = cancel;
    now.onclick = () => finish(true);
    dialog.oncancel = cancel;
    dialog.onkeydown = (e) => e.stopPropagation();
    document.body.append(dialog);
    render();
    dialog.showModal();
    undo.focus();
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
  });
}
