mod notices;
pub(crate) mod power;
pub(crate) use notices::hide_notice_for_capture;
use notices::notice;
mod watch;
use power::Supply;

use crate::{
    logging::{LogLevel, LogStore},
    settings::SettingsStore,
};
use chrono::{Local, NaiveDate, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Display,
    System,
}
impl Mode {
    pub fn label(self) -> &'static str {
        match self {
            Self::Display => "屏幕常亮",
            Self::System => "仅保持 Mac 运行",
        }
    }
    pub fn other(self) -> Self {
        match self {
            Self::Display => Self::System,
            Self::System => Self::Display,
        }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum LockAction {
    #[default]
    Keep,
    System,
    Stop,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    pub mode: Mode,
    pub minutes: u32,
    pub indicator: bool,
    remind: bool,
    notify_on_expiry: bool,
    protect: bool,
    threshold: u8,
    on_lock: LockAction,
    stop_on_unplug: bool,
    long_reminder: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            mode: Mode::Display,
            minutes: 60,
            indicator: true,
            remind: false,
            notify_on_expiry: false,
            protect: true,
            threshold: 15,
            on_lock: LockAction::Keep,
            stop_on_unplug: false,
            long_reminder: true,
        }
    }
}
impl Preferences {
    pub fn validated(&self) -> Result<Self, String> {
        if !matches!(self.minutes, 0 | 15 | 30 | 60 | 120) || !(5..=50).contains(&self.threshold) {
            return Err("请检查保持唤醒的时长和低电量阈值（5% 至 50%）".into());
        }
        Ok(self.clone())
    }
    fn needs_power(&self) -> bool {
        self.protect || self.stop_on_unplug
    }
    fn low(&self, battery: Option<u8>) -> bool {
        self.protect && battery.is_some_and(|n| n <= self.threshold)
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Action {
    Start {
        mode: Mode,
        minutes: u32,
    },
    Until {
        mode: Mode,
        date: String,
        time: String,
        deadline: i64,
    },
    Select {
        mode: Mode,
    },
    Switch,
    Extend {
        minutes: u32,
    },
    Forever,
    Stop,
    Toggle,
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Plan {
    mode: Mode,
    end: Option<i64>,
}

impl Plan {
    fn duration(mode: Mode, minutes: u32, now: i64) -> Result<Self, String> {
        if minutes > 1440 {
            return Err("自定义时长最多 1440 分钟".into());
        }
        Ok(Self {
            mode,
            end: (minutes != 0).then_some(now + 60 * i64::from(minutes)),
        })
    }
    fn until(mode: Mode, date: &str, time: &str, deadline: i64, now: i64) -> Result<Self, String> {
        let day =
            NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| "请指定有效的结束日期")?;
        let clock = NaiveTime::parse_from_str(time, "%H:%M").map_err(|_| "请指定有效的结束时间")?;
        let today = Local
            .timestamp_opt(now, 0)
            .single()
            .ok_or("当前时间无效")?
            .date_naive();
        if day != today && Some(day) != today.succ_opt() {
            return Err("请选择今天或明天的结束时间".into());
        }
        let target = Local
            .from_local_datetime(&day.and_time(clock))
            .single()
            .ok_or("本地时间不存在或有歧义，请重新选择")?
            .timestamp();
        if target != deadline || target <= now {
            return Err("结束时间已过或时区发生变化，请重新选择".into());
        }
        Ok(Self {
            mode,
            end: Some(target),
        })
    }
    fn seconds(self, now: i64) -> Option<i64> {
        self.end.map(|t| (t - now).max(0))
    }
    fn modify(self, action: Action, now: i64) -> Result<Self, String> {
        if self.end.is_some_and(|end| end <= now) {
            return Err("保持唤醒已结束，请重新开启".into());
        }
        match action {
            Action::Switch => Ok(Self {
                mode: self.mode.other(),
                ..self
            }),
            Action::Forever => Ok(Self { end: None, ..self }),
            Action::Extend {
                minutes: minutes @ (30 | 60),
            } => Ok(Self {
                end: Some(self.end.ok_or("当前未设置结束时间")? + 60 * i64::from(minutes)),
                ..self
            }),
            _ => Err("无效的保持唤醒操作".into()),
        }
    }
}

const FOUR_HOURS: i64 = 4 * 3600;

#[derive(Default, Debug)]
struct Protection {
    on_ac: bool,
    reminded: bool,
    long_due: Option<i64>,
}

impl Protection {
    fn power_change(&mut self, prefs: &Preferences, supply: Supply) -> Option<&'static str> {
        let battery = supply.level();
        let unplugged = self.on_ac && battery.is_some();
        self.on_ac = supply == Supply::Ac;
        if prefs.stop_on_unplug && unplugged {
            Some("已断开电源，已结束保持唤醒")
        } else if prefs.low(battery) {
            Some("电量较低，已结束保持唤醒")
        } else {
            None
        }
    }
    fn reminder(
        &mut self,
        prefs: &Preferences,
        left: Option<i64>,
        now: i64,
    ) -> Option<&'static str> {
        if left.is_none() && prefs.long_reminder && self.long_due.is_some_and(|t| t <= now) {
            self.long_due = None;
            Some("不限时唤醒已满 4 小时，可从菜单栏结束")
        } else if prefs.remind && !self.reminded && left.is_some_and(|s| (1..=60).contains(&s)) {
            self.reminded = true;
            Some("保持唤醒将在 1 分钟内结束，可从菜单栏延长")
        } else {
            None
        }
    }
}

struct Session {
    plan: Plan,
    assertion: power::Assertion,
    prefs: Preferences,
    protection: Protection,
    battery_warning: bool,
}
struct PendingStop {
    reason: &'static str,
    error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastEnd {
    at: String,
    reason: String,
}

#[derive(Default)]
struct State {
    session: Option<Session>,
    choice: Option<Mode>,
    failure: Option<PendingStop>,
    last_end: Option<LastEnd>,
    history_dirty: bool,
}
#[derive(Default)]
pub struct Service(Mutex<State>);
const HISTORY: &str = "awake-last-end.json";
impl Service {
    pub fn load(dir: &std::path::Path) -> Self {
        let last_end = std::fs::read(dir.join(HISTORY))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
        Self(Mutex::new(State {
            last_end,
            ..Default::default()
        }))
    }
}

fn save_end(app: &AppHandle) {
    let svc = app.state::<Service>();
    let mut guard = svc.0.lock().unwrap();
    if !std::mem::take(&mut guard.history_dirty) {
        return;
    }
    let Some(last) = guard.last_end.clone() else {
        return;
    };
    drop(guard);
    let save = || -> Result<(), Box<dyn std::error::Error>> {
        let file = app.path().app_data_dir()?.join(HISTORY);
        let tmp = file.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec(&last)?)?;
        std::fs::rename(tmp, file)?;
        Ok(())
    };
    if let Err(e) = save() {
        log(app, LogLevel::Warn, &format!("记录最近结束原因失败：{e}"));
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub mode: Option<Mode>,
    pub selected: Mode,
    pub seconds_left: Option<i64>,
    pub until: Option<String>,
    pub error: Option<String>,
    pub last_end: Option<LastEnd>,
    pub battery_warning: bool,
    pub choice: Option<Mode>,
}
impl State {
    fn status(&self, prefs: &Preferences, now: i64) -> Status {
        let plan = self.session.as_ref().map(|s| s.plan);
        let mode = plan.map(|p| p.mode);
        let until = plan
            .and_then(|p| p.end)
            .and_then(|t| Local.timestamp_opt(t, 0).single())
            .map(|date| {
                let fmt = if date.date_naive() == Local::now().date_naive() {
                    "%H:%M"
                } else {
                    "%m/%d %H:%M"
                };
                date.format(fmt).to_string()
            });
        Status {
            mode,
            selected: mode.or(self.choice).unwrap_or(prefs.mode),
            seconds_left: plan.and_then(|p| p.seconds(now)),
            until,
            error: self.failure.as_ref().map(|f| f.error.clone()),
            last_end: self.last_end.clone(),
            choice: self.choice,
            battery_warning: self.session.as_ref().is_some_and(|s| s.battery_warning),
        }
    }
    fn release(&mut self) -> Result<(), String> {
        if let Some(session) = &mut self.session {
            session.assertion.release()?;
        }
        self.session = None;
        self.failure = None;
        Ok(())
    }
    // 仅结束成功后写入结束记录。更换模式或重新计时只替换电源请求。
    fn finish(&mut self, reason: &'static str) -> Result<&'static str, String> {
        if self.session.is_none() {
            return Ok(reason);
        }
        let reason = self
            .failure
            .as_ref()
            .map_or(reason, |pending| pending.reason);
        if let Err(e) = self.release() {
            let error = format!("{e}，将在 5 秒内自动重试");
            self.failure = Some(PendingStop {
                reason,
                error: error.clone(),
            });
            return Err(error);
        }
        self.last_end = Some(LastEnd {
            at: Local::now().format("%Y-%m-%d %H:%M").to_string(),
            reason: reason.into(),
        });
        self.history_dirty = true;
        Ok(reason)
    }
    fn act(
        &mut self,
        action: Action,
        prefs: &Preferences,
        now: i64,
    ) -> Result<&'static str, String> {
        if self.failure.is_some() && !matches!(action, Action::Stop | Action::Toggle) {
            return Err("正在重试结束保持唤醒，请稍后再开启".into());
        }
        let active = self.session.as_ref();
        let continuing = matches!(
            action,
            Action::Switch | Action::Forever | Action::Extend { .. }
        );
        let plan = match action {
            Action::Select { mode } if active.is_none() => {
                self.choice = Some(mode);
                return Ok("已选择模式");
            }
            Action::Stop => {
                return self.finish("手动结束");
            }
            Action::Toggle if active.is_some() => {
                return self.finish("快捷键结束");
            }
            Action::Toggle => Plan::duration(prefs.mode, prefs.minutes, now)?,
            Action::Start { mode, minutes } => Plan::duration(mode, minutes, now)?,
            Action::Until {
                mode,
                date,
                time,
                deadline,
            } => Plan::until(mode, &date, &time, deadline, now)?,
            other => active
                .ok_or("当前未开启保持唤醒")?
                .plan
                .modify(other, now)?,
        };
        let supply = if prefs.needs_power() {
            Some(power::battery()?)
        } else if plan.end.is_none() {
            power::battery().ok()
        } else {
            None
        };
        let battery = supply.and_then(Supply::level);
        if prefs.low(battery) {
            return Err(format!("电量不高于 {}%，低电量保护已生效", prefs.threshold));
        }
        let mut protection = Protection {
            on_ac: supply == Some(Supply::Ac),
            reminded: false,
            long_due: plan.end.is_none().then_some(now + FOUR_HOURS),
        };
        if let Some(session) = active.filter(|_| continuing) {
            if prefs.stop_on_unplug && session.protection.on_ac && battery.is_some() {
                return self.finish("断开电源后结束");
            }
            if session.plan.end == plan.end {
                protection.reminded = session.protection.reminded;
                protection.long_due = session.protection.long_due;
            }
        }
        let operation = if active.is_none() { "开启" } else { "更新" };
        // 先确认新请求成功，再撤销旧请求。若撤销失败，新请求随局部变量释放。
        let assertion = power::Assertion::acquire(plan.mode, plan.seconds(now))?;
        self.release()?;
        self.choice = None;
        self.session = Some(Session {
            plan,
            assertion,
            prefs: prefs.clone(),
            protection,
            battery_warning: plan.end.is_none() && battery.is_some(),
        });
        Ok(operation)
    }
}

pub fn status(app: &AppHandle, prefs: &Preferences) -> Status {
    app.state::<Service>()
        .0
        .lock()
        .unwrap()
        .status(prefs, Utc::now().timestamp())
}

#[tauri::command]
pub fn awake_status(app: AppHandle) -> Status {
    status(&app, &app.state::<SettingsStore>().snapshot().keep_awake)
}

fn log(app: &AppHandle, level: LogLevel, message: &str) {
    let _ = app.state::<LogStore>().append(level, "keep-awake", message);
}

// 定时器每次触发后都要重新安排，包括未设置到期时间的降级检查。
fn publish(app: &AppHandle, update_ui: bool) -> Status {
    let settings = app.state::<SettingsStore>().snapshot();
    let state = app.state::<Service>();
    let guard = state.0.lock().unwrap();
    let now = Utc::now().timestamp();
    let status = guard.status(&settings.keep_awake, now);
    let delay = guard
        .session
        .as_ref()
        .filter(|s| s.prefs.long_reminder)
        .and_then(|s| s.protection.long_due)
        .map(|due| (due - now).max(1));
    drop(guard);
    watch::schedule(app, &status, &settings.keep_awake, delay);
    save_end(app);
    if update_ui {
        let _ = app.emit_to("main", "awake-changed", &status);
        if let Err(e) = crate::menu::update_awake(app, &settings, &status) {
            log(app, LogLevel::Error, &e);
            notice(
                app,
                "保持唤醒菜单更新失败，请在「设置 → 保持唤醒」中查看状态",
                "error",
            );
        }
    }
    status
}

pub fn preferences_changed(app: &AppHandle, mode_changed: bool) {
    let prefs = app.state::<SettingsStore>().snapshot().keep_awake;
    let state = app.state::<Service>();
    let mut guard = state.0.lock().unwrap();
    if mode_changed {
        guard.choice = None;
    }
    let Some(session) = guard.session.as_mut() else {
        drop(guard);
        publish(app, true);
        return;
    };
    if !session.prefs.stop_on_unplug && prefs.stop_on_unplug {
        // 新开启断电保护时，以本次读取作为基线。
        session.protection.on_ac = false;
    }
    if (session.prefs.remind && !prefs.remind)
        || (session.prefs.long_reminder && !prefs.long_reminder)
    {
        notices::clear();
    }
    session.prefs = prefs;
    drop(guard);
    check(app, Event::Settings);
}

fn perform(app: &AppHandle, action: Action) -> Result<Status, String> {
    let prefs = app.state::<SettingsStore>().snapshot().keep_awake;
    let service = app.state::<Service>();
    let mut state = service.0.lock().unwrap();
    let was_unlimited = state.session.as_ref().is_some_and(|s| s.plan.end.is_none());
    let result = state.act(action, &prefs, Utc::now().timestamp());
    let retry = state.failure.is_some();
    drop(state);
    match result {
        Ok(event) => {
            notices::clear();
            let status = publish(app, true);
            if !was_unlimited && status.battery_warning {
                notice(
                    app,
                    "正在使用电池，不限时唤醒会增加耗电，可从菜单栏结束",
                    "info",
                );
            }
            if status.seconds_left.is_some_and(|n| n <= 60) {
                check(app, Event::Timer);
            }
            log(
                app,
                LogLevel::Info,
                &format!(
                    "{event} · {} · {}",
                    status.selected.label(),
                    status.until.as_deref().unwrap_or(if status.mode.is_some() {
                        "直到手动结束"
                    } else {
                        "未开启"
                    })
                ),
            );
            Ok(status)
        }
        Err(e) => {
            if retry {
                publish(app, true);
            }
            log(app, LogLevel::Error, &e);
            Err(e)
        }
    }
}

// 同一主线程串行处理菜单、快捷键、设置、定时器和系统电源事件。
pub fn trigger(app: &AppHandle, action: Action) {
    let main = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        let toggle = matches!(action, Action::Toggle);
        match perform(&main, action) {
            Err(e) => notice(&main, &e, "error"),
            Ok(s) if toggle && !s.battery_warning => notice(
                &main,
                s.mode.map(Mode::label).unwrap_or("已结束保持唤醒"),
                "success",
            ),
            _ => {}
        }
    }) {
        log(app, LogLevel::Error, &e.to_string());
    }
}

#[tauri::command]
pub async fn awake_action(app: AppHandle, action: Action) -> Result<Status, String> {
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let main = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.try_send(perform(&main, action));
    })
    .map_err(|e| e.to_string())?;
    rx.recv().await.ok_or("保持唤醒操作已取消")?
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Event {
    Timer,
    Power,
    Wake,
    Lock,
    Settings,
}

const EXPIRED: &str = "保持唤醒已到期";

fn should_notify(reason: &str, event: Event, expiry_notice: bool) -> bool {
    event != Event::Lock && (reason != EXPIRED || expiry_notice)
}

fn end_reason(
    left: Option<i64>,
    valid: bool,
    event: Event,
    action: LockAction,
) -> Option<&'static str> {
    if left == Some(0) {
        Some(EXPIRED)
    } else if !valid {
        Some("系统已结束保持唤醒")
    } else if event == Event::Lock && action == LockAction::Stop {
        Some("锁屏后已结束保持唤醒")
    } else {
        None
    }
}

fn downgrade(event: Event, action: LockAction, mode: Mode) -> bool {
    event == Event::Lock && action == LockAction::System && mode == Mode::Display
}

fn check(app: &AppHandle, event: Event) {
    let state = app.state::<Service>();
    let mut guard = state.0.lock().unwrap();
    let pending = guard.failure.as_ref().map(|p| p.reason);
    let Some(session) = guard.session.as_mut() else {
        return;
    };
    let now = Utc::now().timestamp();
    let left = session.plan.seconds(now);
    let mut message = None;
    let mut reason = pending.or_else(|| {
        end_reason(
            left,
            session.assertion.exists(),
            event,
            session.prefs.on_lock,
        )
    });
    let expiry_notice = session.prefs.notify_on_expiry;
    let old_warning = session.battery_warning;
    if reason.is_none() && session.prefs.needs_power() {
        reason = match power::battery() {
            Ok(supply) => {
                session.battery_warning = left.is_none() && supply.level().is_some();
                session.protection.power_change(&session.prefs, supply)
            }
            Err(_) => Some("无法读取电源状态，已结束保持唤醒"),
        };
    }
    if left.is_none() && !session.prefs.needs_power() && reason.is_none() {
        session.battery_warning = power::battery().is_ok_and(|s| s.level().is_some());
    }
    let warning_changed = old_warning != session.battery_warning;
    let mut switched = false;
    if reason.is_none() && downgrade(event, session.prefs.on_lock, session.plan.mode) {
        match power::Assertion::acquire(Mode::System, left).and_then(|new| {
            session.assertion.release()?;
            session.assertion = new;
            session.plan.mode = Mode::System;
            Ok(())
        }) {
            Ok(()) => {
                switched = true;
                log(app, LogLevel::Info, "锁屏后已切换为仅保持 Mac 运行");
            }
            Err(e) => {
                log(app, LogLevel::Error, &e);
                reason = Some("锁屏后切换失败，已结束保持唤醒");
            }
        }
    }
    if let Some(reason) = reason {
        notices::clear();
        if let Err(e) = guard.finish(reason) {
            if pending.is_none() {
                log(app, LogLevel::Error, &e);
                message = Some((e, "error"));
            }
        } else {
            log(app, LogLevel::Info, reason);
            if should_notify(reason, event, expiry_notice) {
                message = Some((reason.to_string(), "info"));
            }
        }
    } else if let Some(text) = session.protection.reminder(&session.prefs, left, now) {
        message = Some((text.into(), "info"));
    }
    let update_ui = warning_changed
        || reason.is_some()
        || switched
        || event == Event::Wake
        || (left.is_some() && event != Event::Power);
    drop(guard);
    publish(app, update_ui);
    if let Some((text, tone)) = message {
        notice(app, &text, tone);
    }
}

pub fn shutdown(app: &AppHandle) {
    notices::clear();
    watch::stop();
    if let Some(service) = app.try_state::<Service>() {
        let result = service.0.lock().unwrap().finish("应用退出");
        if let Err(e) = result {
            log(app, LogLevel::Error, &e);
        }
        save_end(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duration_switch_extend_and_sleep() {
        let plan = Plan::duration(Mode::Display, 60, 1000).unwrap();
        let switched = plan.modify(Action::Switch, 1060).unwrap();
        assert_eq!(switched.mode, Mode::System);
        assert_eq!(switched.end, plan.end);
        let longer = switched
            .modify(Action::Extend { minutes: 30 }, 1120)
            .unwrap();
        assert_eq!(longer.end, Some(6400));
        assert_eq!(longer.seconds(6540), Some(0));
        assert!(longer.modify(Action::Switch, 6400).is_err());
        assert_eq!(plan.modify(Action::Forever, 1100).unwrap().end, None);
        assert!(Plan::duration(Mode::System, 1441, 0).is_err());
        assert!(Plan::duration(Mode::System, 0, 0).unwrap().end.is_none());
    }
    #[test]
    fn explicit_day_never_rolls_over() {
        let start = Local
            .with_ymd_and_hms(2026, 12, 21, 23, 55, 0)
            .unwrap()
            .timestamp();
        let target = start + 900;
        let until = Plan::until(Mode::Display, "2026-12-22", "00:10", target, start).unwrap();
        for (day, deadline, now) in [
            ("2026-12-21", target, start),
            ("2026-12-22", target, target),
            ("2026-12-22", target + 3600, start),
            ("2026-12-23", target + 86400, start),
        ] {
            assert!(Plan::until(Mode::Display, day, "00:10", deadline, now).is_err());
        }
        assert_eq!(until.seconds(start), Some(900));
        assert!(Plan::until(Mode::Display, "2026-12-22", "24:50", target, start).is_err());
    }
    #[test]
    fn power_transition_and_live_threshold() {
        let mut policy = Protection::default();
        let mut prefs = Preferences {
            stop_on_unplug: true,
            ..Default::default()
        };
        assert_eq!(policy.power_change(&prefs, Supply::Battery(30)), None);
        assert_eq!(policy.power_change(&prefs, Supply::Battery(29)), None);
        assert_eq!(policy.power_change(&prefs, Supply::Ac), None);
        assert!(policy
            .power_change(&prefs, Supply::Battery(29))
            .unwrap()
            .contains("断开"));
        prefs.stop_on_unplug = false;
        prefs.threshold = 30;
        assert!(policy
            .power_change(&prefs, Supply::Battery(29))
            .unwrap()
            .contains("电量"));
        prefs.protect = false;
        assert_eq!(policy.power_change(&prefs, Supply::Battery(1)), None);
        assert!(!prefs.needs_power());
    }
    #[test]
    fn reminders_are_once_and_rechecked_after_wake() {
        let mut policy = Protection {
            long_due: Some(FOUR_HOURS),
            ..Default::default()
        };
        let mut prefs = Preferences {
            remind: true,
            long_reminder: false,
            ..Default::default()
        };
        assert!(policy.reminder(&prefs, None, FOUR_HOURS).is_none());
        prefs.long_reminder = true;
        assert!(policy.reminder(&prefs, None, FOUR_HOURS - 1).is_none());
        assert!(policy.reminder(&prefs, None, FOUR_HOURS + 300).is_some());
        assert!(policy.reminder(&prefs, None, FOUR_HOURS + 301).is_none());
        assert!(policy.reminder(&prefs, Some(61), 0).is_none());
        assert!(policy.reminder(&prefs, Some(60), 1).is_some());
        assert!(policy.reminder(&prefs, Some(58), 3).is_none());
    }
    #[test]
    fn lock_and_wake_never_restart_expired_sessions() {
        assert!(end_reason(Some(0), false, Event::Wake, LockAction::Keep)
            .unwrap()
            .contains("到期"));
        assert!(end_reason(Some(100), false, Event::Wake, LockAction::Stop)
            .unwrap()
            .contains("系统"));
        assert_eq!(end_reason(None, true, Event::Wake, LockAction::Stop), None);
        assert!(end_reason(None, true, Event::Lock, LockAction::Stop).is_some());
        assert_eq!(end_reason(None, true, Event::Lock, LockAction::Keep), None);
        assert!(downgrade(Event::Lock, LockAction::System, Mode::Display));
        assert!(!downgrade(Event::Lock, LockAction::System, Mode::System));
        assert!(!downgrade(Event::Wake, LockAction::System, Mode::Display));
    }
    #[test]
    fn failed_manual_or_shortcut_stop_retries_without_losing_reason() {
        for (action, expected) in [(Action::Stop, "手动结束"), (Action::Toggle, "快捷键结束")]
        {
            let prefs = Preferences::default();
            let mut state = State {
                session: Some(Session {
                    plan: Plan::duration(Mode::System, 0, 0).unwrap(),
                    assertion: power::Assertion::failing_once(),
                    prefs: prefs.clone(),
                    protection: Protection::default(),
                    battery_warning: false,
                }),
                ..Default::default()
            };
            assert!(state
                .act(action, &prefs, 0)
                .unwrap_err()
                .contains("自动重试"));
            let status = state.status(&prefs, 0);
            assert!(status.error.is_some() && status.mode == Some(Mode::System));
            assert!(status.last_end.is_none());
            assert!(state.act(Action::Switch, &prefs, 1).is_err());
            assert_eq!(state.finish("重试").unwrap(), expected);
            let status = state.status(&prefs, 5);
            assert!(status.mode.is_none() && status.error.is_none());
            assert_eq!(status.last_end.unwrap().reason, expected);
            assert!(state.history_dirty);
        }
    }

    #[test]
    fn expiry_notifications_are_opt_in() {
        assert!(!should_notify(
            EXPIRED,
            Event::Timer,
            Preferences::default().notify_on_expiry
        ));
        assert!(should_notify(EXPIRED, Event::Timer, true));
        assert!(should_notify("电量较低", Event::Power, false));
        assert!(!should_notify("锁屏后已结束", Event::Lock, true));
    }

    #[test]
    fn protection_and_defaults() {
        let mut prefs: Preferences = serde_json::from_str("{}").unwrap();
        assert_eq!(prefs.on_lock, LockAction::Keep);
        assert!(!prefs.stop_on_unplug);
        assert!(prefs.long_reminder);
        assert!(prefs.low(Some(15)));
        assert!(!prefs.low(Some(16)));
        assert!(!prefs.low(None));
        prefs.protect = false;
        assert!(!prefs.low(Some(1)));
        prefs.threshold = 100;
        assert!(prefs.validated().is_err());
        assert!(State::default().status(&prefs, 100).mode.is_none());
    }
    #[test]
    #[ignore = "实机短暂测试会话切换"]
    fn real_session() {
        let mut state = State::default();
        let prefs = Preferences {
            protect: false,
            ..Default::default()
        };
        let now = Utc::now().timestamp();
        state.act(Action::Toggle, &prefs, now).unwrap();
        state.act(Action::Switch, &prefs, now).unwrap();
        state
            .act(Action::Extend { minutes: 60 }, &prefs, now)
            .unwrap();
        assert_eq!(state.status(&prefs, now).seconds_left, Some(7200));
        assert_eq!(state.status(&prefs, now).mode, Some(Mode::System));
        state.act(Action::Forever, &prefs, now).unwrap();
        assert_eq!(state.status(&prefs, now).seconds_left, None);
        assert!(state.session.as_ref().unwrap().assertion.exists());
        state.act(Action::Switch, &prefs, now + 100).unwrap();
        assert_eq!(
            state.session.as_ref().unwrap().protection.long_due,
            Some(now + FOUR_HOURS)
        );
        state.act(Action::Toggle, &prefs, now).unwrap();
        assert_eq!(state.status(&prefs, now).mode, None);
    }
}
