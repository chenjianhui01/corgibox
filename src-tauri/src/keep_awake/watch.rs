//! 仅有会话时注册主运行循环事件。到期时间用绝对时间，休眠计入时长。
use super::{check, log, Event, LockAction, LogLevel, Preferences, Status};
use block2::RcBlock;
use core_foundation::{
    base::TCFType,
    date::CFDate,
    runloop::{
        kCFRunLoopCommonModes, CFRunLoop, CFRunLoopSource, CFRunLoopSourceInvalidate,
        CFRunLoopSourceRef, CFRunLoopTimer, CFRunLoopTimerInvalidate, CFRunLoopTimerRef,
    },
};
use core_foundation::{dictionary::CFDictionaryRef, string::CFString};
use core_foundation_sys::notification_center::*;
use objc2_app_kit::{NSWorkspace, NSWorkspaceDidWakeNotification};
use objc2_foundation::{NSNotification, NSOperationQueue};
use std::{
    cell::RefCell,
    ffi::c_void,
    ptr::{null_mut, NonNull},
};
use tauri::AppHandle;

extern "C" {
    fn IOPSNotificationCreateRunLoopSource(
        callback: extern "C" fn(*mut c_void),
        context: *mut c_void,
    ) -> CFRunLoopSourceRef;
}

struct Watch {
    app: AppHandle,
    source: Option<CFRunLoopSource>,
    fallback: bool,
    lock_name: Option<CFString>,
    timer: Option<CFRunLoopTimer>,
    remove_observer: Option<Box<dyn FnOnce()>>,
}

thread_local! {
    static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) };
}

fn changed(event: Event) {
    let app = WATCH.with(|w| w.borrow().as_ref().map(|w| w.app.clone()));
    if let Some(app) = app {
        check(&app, event);
    }
}
extern "C" fn on_timer(_: CFRunLoopTimerRef, _: *mut c_void) {
    changed(Event::Timer);
}
extern "C" fn on_power(_: *mut c_void) {
    changed(Event::Power);
}

// 分布式通知的回调在主运行循环交付，不保留会话指针。
static LOCK_OBSERVER: u8 = 0;
extern "C" fn on_lock(
    _: CFNotificationCenterRef,
    _: *mut c_void,
    _: CFNotificationName,
    _: *const c_void,
    _: CFDictionaryRef,
) {
    changed(Event::Lock);
}
impl Watch {
    fn observe_lock(&mut self, enabled: bool) {
        if enabled == self.lock_name.is_some() {
            return;
        }
        let observer = std::ptr::addr_of!(LOCK_OBSERVER).cast();
        unsafe {
            let center = CFNotificationCenterGetDistributedCenter();
            if let Some(name) = self.lock_name.take() {
                CFNotificationCenterRemoveObserver(
                    center,
                    observer,
                    name.as_concrete_TypeRef(),
                    std::ptr::null(),
                );
            } else {
                let name = CFString::new("com.apple.screenIsLocked");
                CFNotificationCenterAddObserver(
                    center,
                    observer,
                    on_lock,
                    name.as_concrete_TypeRef(),
                    std::ptr::null(),
                    CFNotificationSuspensionBehaviorDeliverImmediately,
                );
                self.lock_name = Some(name);
            }
        }
    }
    fn remove_source(&mut self) {
        if let Some(source) = self.source.take() {
            unsafe { CFRunLoopSourceInvalidate(source.as_concrete_TypeRef()) };
        }
    }
    fn new(app: &AppHandle) -> Self {
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        let block = RcBlock::new(|_: NonNull<NSNotification>| changed(Event::Wake));
        let observer = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceDidWakeNotification),
                None,
                Some(&NSOperationQueue::mainQueue()),
                &block,
            )
        };
        Self {
            app: app.clone(),
            source: None,
            fallback: false,
            lock_name: None,
            timer: None,
            remove_observer: Some(Box::new(move || unsafe {
                center.removeObserver((*observer).as_ref())
            })),
        }
    }

    fn cancel_timer(&mut self) {
        if let Some(timer) = self.timer.take() {
            unsafe { CFRunLoopTimerInvalidate(timer.as_concrete_TypeRef()) };
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.cancel_timer();
        self.remove_source();
        self.observe_lock(false);
        if let Some(remove) = self.remove_observer.take() {
            remove();
        }
    }
}

pub fn stop() {
    WATCH.with(|slot| drop(slot.take()));
}

fn next_delay(
    left: Option<i64>,
    reminder: Option<i64>,
    fallback: bool,
    retry: bool,
) -> Option<i64> {
    [
        left.filter(|&s| s > 0 || !retry)
            .map(|s| (s.max(1) - 1) % 60 + 1),
        reminder,
        fallback.then_some(60),
        retry.then_some(5),
    ]
    .into_iter()
    .flatten()
    .min()
}

pub fn schedule(app: &AppHandle, status: &Status, prefs: &Preferences, reminder: Option<i64>) {
    if status.mode.is_none() {
        stop();
        return;
    }
    WATCH.with(|slot| {
        let mut slot = slot.borrow_mut();
        let w = slot.get_or_insert_with(|| Watch::new(app));
        w.cancel_timer();
        w.observe_lock(prefs.on_lock != LockAction::Keep);
        if !prefs.needs_power() && status.seconds_left.is_some() {
            w.remove_source();
            w.fallback = false;
        } else if w.source.is_none() {
            unsafe {
                let raw = IOPSNotificationCreateRunLoopSource(on_power, null_mut());
                if raw.is_null() {
                    if !w.fallback {
                        log(
                            app,
                            LogLevel::Warn,
                            "电源监听不可用，每分钟检查电源并重试注册",
                        );
                    }
                    w.fallback = true;
                } else {
                    let source = CFRunLoopSource::wrap_under_create_rule(raw);
                    CFRunLoop::get_main().add_source(&source, kCFRunLoopCommonModes);
                    w.source = Some(source);
                    if w.fallback {
                        log(app, LogLevel::Info, "电源监听已恢复");
                    }
                    w.fallback = false;
                }
            }
        }
        if let Some(seconds) = next_delay(
            status.seconds_left,
            reminder,
            w.fallback,
            status.error.is_some(),
        ) {
            let timer = CFRunLoopTimer::new(
                CFDate::now().abs_time().floor() + seconds as f64,
                0.,
                0,
                0,
                on_timer,
                null_mut(),
            );
            CFRunLoop::get_main().add_timer(&timer, unsafe { kCFRunLoopCommonModes });
            w.timer = Some(timer);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unlimited_retries_until_source_recovers() {
        for fallback in [true, true, true, false] {
            assert_eq!(
                next_delay(None, None, fallback, false),
                fallback.then_some(60)
            );
        }
        assert_eq!(next_delay(None, Some(14400), false, false), Some(14400));
        assert_eq!(next_delay(None, Some(45), true, false), Some(45));
        assert_eq!(next_delay(Some(68), None, true, false), Some(8));
        assert_eq!(next_delay(None, None, true, true), Some(5));
        assert_eq!(next_delay(Some(2), None, true, true), Some(2));
        assert_eq!(next_delay(Some(0), None, false, true), Some(5));
    }
}
