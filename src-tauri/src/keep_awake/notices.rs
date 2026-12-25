//! 截图和 OCR 错误优先。只保留最近一条未过期唤醒提示，空闲时没有轮询。
use super::{log, LogLevel};
use crate::{
    native_selection::NativeSelectionState,
    windows::{self, CaptureToastSession},
};
use core_foundation::{
    base::TCFType,
    date::CFDate,
    runloop::{
        kCFRunLoopCommonModes, CFRunLoop, CFRunLoopTimer, CFRunLoopTimerInvalidate,
        CFRunLoopTimerRef,
    },
};
use std::{
    cell::RefCell,
    ffi::c_void,
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Manager};

struct Pending {
    app: AppHandle,
    message: String,
    tone: &'static str,
    expires: SystemTime,
    timer: CFRunLoopTimer,
}
thread_local! {
    static PENDING:RefCell<Option<Pending>>=const { RefCell::new(None) };
}

pub(super) fn clear() {
    if let Some(pending) = PENDING.with(|slot| slot.take()) {
        unsafe { CFRunLoopTimerInvalidate(pending.timer.as_concrete_TypeRef()) }
    }
}

fn blocked(app: &AppHandle) -> bool {
    app.state::<NativeSelectionState>().active()
        || crate::ocr::background_busy()
        || app
            .get_webview_window("capture-toast")
            .is_some_and(|w| w.is_visible().unwrap_or(true))
}

pub(crate) fn hide_notice_for_capture(app: &AppHandle) {
    // 截图入口已标记为忙。只隐藏唤醒提示，保留截图和 OCR 的操作按钮。
    let Some(window) = app.get_webview_window("capture-toast") else {
        return;
    };
    let awake = app
        .state::<CaptureToastSession>()
        .0
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|p| p.action.is_none());
    if awake && window.is_visible().unwrap_or(false) {
        let _ = window.hide();
    }
}

fn show(app: &AppHandle, message: &str, tone: &str) {
    if let Err(e) = windows::show_capture_toast(app, message, tone, 6500, None, None) {
        log(
            app,
            LogLevel::Warn,
            &format!("{message}（提示显示失败：{e}）"),
        );
    } else if app.state::<NativeSelectionState>().active() {
        hide_notice_for_capture(app);
    }
}

extern "C" fn retry(timer: CFRunLoopTimerRef, _: *mut c_void) {
    let Some(pending) = PENDING.with(|slot| slot.take()) else {
        return;
    };
    if pending.timer.as_concrete_TypeRef() != timer {
        PENDING.with(|slot| slot.replace(Some(pending)));
        return;
    }
    let expired = SystemTime::now() >= pending.expires;
    if !expired && blocked(&pending.app) {
        PENDING.with(|slot| slot.replace(Some(pending)));
        return;
    }
    unsafe { CFRunLoopTimerInvalidate(timer) };
    if !expired {
        show(&pending.app, &pending.message, pending.tone);
    }
}

pub(super) fn notice(app: &AppHandle, message: &str, tone: &'static str) {
    clear();
    if !blocked(app) {
        return show(app, message, tone);
    }
    let timer = CFRunLoopTimer::new(
        CFDate::now().abs_time() + 1.,
        1.,
        0,
        0,
        retry,
        std::ptr::null_mut(),
    );
    CFRunLoop::get_main().add_timer(&timer, unsafe { kCFRunLoopCommonModes });
    PENDING.with(|slot| {
        slot.replace(Some(Pending {
            app: app.clone(),
            message: message.to_owned(),
            tone,
            expires: SystemTime::now() + Duration::from_secs(30),
            timer,
        }))
    });
}
