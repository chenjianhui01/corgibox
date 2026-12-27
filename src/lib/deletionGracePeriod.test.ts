import { it, vi, expect, afterEach } from "vitest";
import { deletionGracePeriod } from "./deletionGracePeriod";
afterEach(() => vi.useRealTimers());
it("延迟删除支持撤销、失焦取消、立即删除和倒计时", async () => {
  vi.useFakeTimers();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  for (const action of ["撤销", "blur", "立即删除", "timer"]) {
    const outcome = deletionGracePeriod(3);
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      ".delete-grace button",
    );
    if (action === "timer") {
      vi.advanceTimersByTime(9000);
      expect(document.querySelector(".delete-grace")).toBeTruthy();
      vi.advanceTimersByTime(1000);
    } else if (action === "blur") window.dispatchEvent(new Event("blur"));
    else buttons[action === "撤销" ? 0 : 1].click();
    expect(await outcome).toBe(["timer", "立即删除"].includes(action));
    expect(document.querySelector(".delete-grace")).toBeNull();
  }
});
