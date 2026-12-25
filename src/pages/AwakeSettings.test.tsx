import {
  render,
  fireEvent,
  screen,
  waitFor,
  act,
} from "@testing-library/react";
import { it, vi, expect, beforeEach, afterEach } from "vitest";
import { AwakeSettings } from "./AwakeSettings";
import type { AwakePreferences, AwakeStatus } from "../types";

const mock = vi.hoisted(() => ({
  invoke: vi.fn(),
  notify: (_s: AwakeStatus) => {},
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("../lib/useAppEvent", () => ({
  useAppEvent: (_name: string, callback: typeof mock.notify) => {
    mock.notify = callback;
  },
}));
const prefs: AwakePreferences = {
  mode: "display",
  minutes: 60,
  protect: true,
  threshold: 15,
  onLock: "keep",
  stopOnUnplug: false,
  longReminder: true,
  indicator: true,
  remind: false,
  notifyOnExpiry: false,
};
const off: AwakeStatus = {
  mode: null,
  until: null,
  secondsLeft: null,
  selected: "display",
  choice: null,
  lastEnd: null,
  batteryWarning: false,
  error: null,
};
const on: AwakeStatus = {
  ...off,
  mode: "system",
  until: "14:30",
  secondsLeft: 2500,
};
const mount = () =>
  render(
    <AwakeSettings
      change={vi.fn()}
      closeEditor={vi.fn()}
      prefs={{ ...prefs, minutes: 30 }}
      saved={prefs}
    />,
  );
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  mock.invoke.mockReset().mockResolvedValueOnce(off);
});
afterEach(() => vi.unstubAllGlobals());

it("即时操作使用已保存的时长，菜单事件切换模式并同步结束", async () => {
  mount();
  const start = screen.getByText("开启保持唤醒");
  await waitFor(() => expect(start).toBeEnabled());
  mock.invoke.mockResolvedValueOnce({ ...on, mode: "display" });
  fireEvent.click(start);
  expect(await screen.findByText("剩余 42 分钟 · 14:30 结束")).toBeVisible();
  expect(mock.invoke).toHaveBeenCalledWith("awake_action", {
    action: { type: "start", mode: "display", minutes: 60 },
  });
  act(() => mock.notify(on));
  expect(screen.getByText("切换为屏幕常亮")).toBeVisible();
  mock.invoke.mockResolvedValueOnce(off);
  fireEvent.click(screen.getByRole("button", { name: "结束保持唤醒" }));
  expect(await screen.findByText("未开启")).toBeVisible();
});

it("拒绝无效分钟数，低电量失败后允许重新尝试", async () => {
  mount();
  await screen.findByText("未开启");
  fireEvent.click(screen.getByText("自定义时长"));
  const field = screen.getByLabelText("自定义分钟数");
  fireEvent.change(field, { target: { value: "0" } });
  fireEvent.click(screen.getByText("立即开启"));
  expect(screen.getByRole("alert")).toHaveTextContent("24 小时");
  expect(mock.invoke).toHaveBeenCalledTimes(1);
  fireEvent.change(field, { target: { value: "90" } });
  mock.invoke.mockRejectedValueOnce("低电量保护已生效");
  fireEvent.click(screen.getByText("立即开启"));
  await screen.findByText("低电量保护已生效");
  expect(screen.getByText("立即开启")).toBeEnabled();
  expect(mock.invoke).toHaveBeenLastCalledWith("awake_action", {
    action: { type: "start", mode: "display", minutes: 90 },
  });
});

it("切换到无限时间后隐藏延长操作，仍允许重新定时", async () => {
  mount();
  await screen.findByText("未开启");
  act(() => mock.notify({ ...on, secondsLeft: null, until: null }));
  expect(screen.queryByText("延长 30 分钟")).toBeNull();
  fireEvent.click(screen.getByText("指定结束时间"));
  fireEvent.change(screen.getByLabelText("结束小时"), {
    target: { value: "22" },
  });
  fireEvent.change(screen.getByLabelText("结束分钟"), {
    target: { value: "15" },
  });
  mock.invoke.mockResolvedValueOnce(on);
  fireEvent.click(screen.getByText("重新计时"));
  await screen.findByText("延长 30 分钟");
  expect(mock.invoke).toHaveBeenLastCalledWith("awake_action", {
    action: {
      type: "until",
      time: "22:15",
      date: expect.any(String),
      deadline: expect.any(Number),
      mode: "system",
    },
  });
});

it.each([
  ["", "1", 1, "1 分钟"],
  ["2", "", 120, "2 小时"],
  ["1", "30", 90, "1 小时 30 分钟"],
  ["", "90", 90, "1 小时 30 分钟"],
  ["24", "0", 1440, "24 小时"],
])("支持自定义 %s 小时 %s 分钟", async (hours, minutes, total, label) => {
  mount();
  await screen.findByText("未开启");
  fireEvent.click(screen.getByText("自定义时长"));
  fireEvent.change(screen.getByLabelText("自定义小时数"), {
    target: { value: hours },
  });
  const field = screen.getByLabelText("自定义分钟数");
  fireEvent.change(field, { target: { value: minutes } });
  mock.invoke.mockResolvedValueOnce({
    ...on,
    secondsLeft: total * 60,
    mode: "display",
  });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(mock.invoke).toHaveBeenLastCalledWith("awake_action", {
    action: { type: "start", mode: "display", minutes: total },
  });
  expect(
    await screen.findByText("剩余 " + label + " · 14:30 结束"),
  ).toBeVisible();
});

it("时长与时刻独立校验，非法输入不触发唤醒", async () => {
  mount();
  await screen.findByText("未开启");
  fireEvent.click(screen.getByText("自定义时长"));
  for (const [hours, minutes] of [
    ["", ""],
    ["24", "1"],
    ["-1", "90"],
    ["1.5", "0"],
    ["1", "a"],
  ]) {
    fireEvent.change(screen.getByLabelText("自定义小时数"), {
      target: { value: hours },
    });
    fireEvent.change(screen.getByLabelText("自定义分钟数"), {
      target: { value: minutes },
    });
    fireEvent.click(screen.getByText("立即开启"));
    expect(screen.getByRole("alert")).toHaveTextContent("24 小时");
  }
  fireEvent.click(screen.getByText("指定结束时间"));
  fireEvent.change(screen.getByLabelText("结束小时"), {
    target: { value: "0" },
  });
  fireEvent.change(screen.getByLabelText("结束分钟"), {
    target: { value: "60" },
  });
  fireEvent.click(screen.getByText("立即开启"));
  expect(screen.getByRole("alert")).toHaveTextContent("0–59");
  expect(mock.invoke).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText("结束分钟"), {
    target: { value: "5" },
  });
  mock.invoke.mockResolvedValueOnce(on);
  fireEvent.keyDown(screen.getByLabelText("结束小时"), { key: "Enter" });
  await screen.findByRole("button", { name: "结束保持唤醒" });
  expect(mock.invoke).toHaveBeenLastCalledWith("awake_action", {
    action: {
      type: "until",
      time: "00:05",
      date: expect.any(String),
      deadline: expect.any(Number),
      mode: "display",
    },
  });
});

it("跨午夜预览和提交使用相同的本地日期和时间", async () => {
  vi.setSystemTime(new Date(2026, 11, 31, 23, 55));
  try {
    mount();
    await screen.findByText("未开启");
    fireEvent.click(screen.getByText("指定结束时间"));
    fireEvent.change(screen.getByLabelText("结束分钟"), {
      target: { value: "10" },
    });
    expect(
      screen.getByText("明天 2027-01-01 00:10").parentNode,
    ).toHaveTextContent("约 15 分钟");
    mock.invoke.mockResolvedValueOnce(on);
    fireEvent.click(screen.getByText("立即开启"));
    await screen.findByRole("button", { name: "结束保持唤醒" });
    expect(mock.invoke).toHaveBeenLastCalledWith("awake_action", {
      action: {
        type: "until",
        mode: "display",
        date: "2027-01-01",
        time: "00:10",
        deadline: new Date(2027, 0, 1, 0, 10).getTime() / 1000,
      },
    });
  } finally {
    vi.useRealTimers();
  }
});

it("预览后时间已过，不会静默延至次日", async () => {
  vi.setSystemTime(new Date(2026, 11, 21, 10, 0));
  try {
    mount();
    await screen.findByText("未开启");
    fireEvent.click(screen.getByText("指定结束时间"));
    expect(screen.getByText("今天 2026-12-21 11:00")).toBeVisible();
    vi.setSystemTime(new Date(2026, 11, 21, 11, 0));
    act(() => mock.notify({ ...on, secondsLeft: 30 }));
    fireEvent.click(screen.getByText("重新计时"));
    expect(screen.getByRole("alert")).toHaveTextContent("结束时间已过");
    expect(mock.invoke).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("锁屏、断电和不限时提醒可以分别配置", async () => {
  const change = vi.fn();
  render(
    <AwakeSettings
      prefs={prefs}
      saved={prefs}
      change={change}
      closeEditor={vi.fn()}
    />,
  );
  await screen.findByText("未开启");
  fireEvent.change(screen.getByLabelText("锁屏后"), {
    target: { value: "system" },
  });
  expect(change).toHaveBeenLastCalledWith({ ...prefs, onLock: "system" });
  fireEvent.click(screen.getByLabelText("断开电源后自动结束"));
  expect(change).toHaveBeenLastCalledWith({ ...prefs, stopOnUnplug: true });
  fireEvent.click(screen.getByLabelText("不限时唤醒满 4 小时提醒"));
  expect(change).toHaveBeenLastCalledWith({ ...prefs, longReminder: false });
});

it("保存默认模式后即使旧状态未刷新，也按新设置开始自定义唤醒", async () => {
  const view = mount();
  await screen.findByText("未开启");
  const saved: AwakePreferences = { ...prefs, mode: "system" };
  view.rerender(
    <AwakeSettings
      saved={saved}
      prefs={saved}
      change={vi.fn()}
      closeEditor={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText("自定义时长"));
  expect(screen.getByLabelText("本次唤醒模式")).toHaveValue("system");
  fireEvent.change(screen.getByLabelText("自定义分钟数"), {
    target: { value: "10" },
  });
  mock.invoke.mockResolvedValueOnce(on);
  fireEvent.click(screen.getByText("立即开启"));
  await screen.findByRole("button", { name: "结束保持唤醒" });
  expect(mock.invoke).toHaveBeenLastCalledWith("awake_action", {
    action: { type: "start", minutes: 10, mode: "system" },
  });
});

it("只记忆成功开启的时长，重新打开时按小时和分钟回填", async () => {
  const view = mount();
  await screen.findByText("未开启");
  fireEvent.click(screen.getByText("自定义时长"));
  fireEvent.change(screen.getByLabelText("自定义分钟数"), {
    target: { value: "90" },
  });
  mock.invoke.mockResolvedValueOnce(on);
  fireEvent.click(screen.getByText("立即开启"));
  await screen.findByRole("button", { name: "结束保持唤醒" });
  view.unmount();
  mock.invoke.mockResolvedValueOnce(off);
  mount();
  await screen.findByText("未开启");
  fireEvent.click(screen.getByText("自定义时长"));
  expect(screen.getByLabelText("自定义小时数")).toHaveValue("1");
  expect(screen.getByLabelText("自定义分钟数")).toHaveValue("30");
  fireEvent.change(screen.getByLabelText("自定义分钟数"), {
    target: { value: "48" },
  });
  mock.invoke.mockRejectedValueOnce("未能开启");
  fireEvent.click(screen.getByText("立即开启"));
  await screen.findByText("未能开启");
  fireEvent.click(screen.getByText("取消"));
  fireEvent.click(screen.getByText("自定义时长"));
  expect(screen.getByLabelText("自定义分钟数")).toHaveValue("30");
});

it("手动选今天拒绝过去的时刻，选明天后允许选晚于当前时间的时刻", async () => {
  vi.setSystemTime(new Date(2026, 11, 31, 10, 0));
  try {
    mount();
    await screen.findByText("未开启");
    fireEvent.click(screen.getByText("指定结束时间"));
    fireEvent.change(screen.getByLabelText("结束日期"), {
      target: { value: "2026-12-31" },
    });
    fireEvent.change(screen.getByLabelText("结束小时"), {
      target: { value: "09" },
    });
    fireEvent.click(screen.getByText("立即开启"));
    expect(screen.getByRole("alert")).toHaveTextContent("结束时间已过");
    expect(mock.invoke).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("结束日期"), {
      target: { value: "2027-01-01" },
    });
    fireEvent.change(screen.getByLabelText("结束小时"), {
      target: { value: "12" },
    });
    expect(screen.getByText("明天 2027-01-01 12:00")).toBeVisible();
    mock.invoke.mockResolvedValueOnce(on);
    fireEvent.click(screen.getByText("立即开启"));
    await screen.findByRole("button", { name: "结束保持唤醒" });
    expect(mock.invoke).toHaveBeenLastCalledWith("awake_action", {
      action: {
        type: "until",
        mode: "display",
        date: "2027-01-01",
        time: "12:00",
        deadline: new Date(2027, 0, 1, 12, 0).getTime() / 1000,
      },
    });
  } finally {
    vi.useRealTimers();
  }
});

it("到期后提醒独立于提前提醒，显示电池提示和最近结束原因", async () => {
  const change = vi.fn();
  render(
    <AwakeSettings
      prefs={prefs}
      saved={prefs}
      change={change}
      closeEditor={vi.fn()}
    />,
  );
  await screen.findByText("未开启");
  fireEvent.click(screen.getByLabelText("自然到期后提醒"));
  expect(change).toHaveBeenLastCalledWith({
    ...prefs,
    notifyOnExpiry: true,
    remind: false,
  });
  act(() =>
    mock.notify({
      ...on,
      secondsLeft: null,
      until: null,
      batteryWarning: true,
    }),
  );
  expect(screen.getByRole("note")).toHaveTextContent("正在使用电池");
  act(() =>
    mock.notify({
      ...off,
      lastEnd: { at: "2026-12-21 10:13", reason: "手动结束" },
    }),
  );
  expect(screen.queryByRole("note")).toBeNull();
  expect(
    screen.getByText("上次结束 · 2026-12-21 10:13 · 手动结束"),
  ).toBeVisible();
});
