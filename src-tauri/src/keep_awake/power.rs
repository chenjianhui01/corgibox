//! macOS 电源请求与电池状态。所有 Copy/Create 返回值在这里配对释放。
use super::Mode;
use core_foundation::{
    array::{CFArray, CFArrayRef},
    base::{CFType, CFTypeRef, TCFType},
    dictionary::{CFDictionary, CFDictionaryRef},
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use std::ptr::null;

#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IOPMAssertionCreateWithDescription(
        kind: CFStringRef,
        name: CFStringRef,
        details: CFStringRef,
        reason: CFStringRef,
        bundle: CFStringRef,
        timeout: f64,
        action: CFStringRef,
        id: *mut u32,
    ) -> i32;
    fn IOPMAssertionRelease(id: u32) -> i32;
    fn IOPMAssertionCopyProperties(id: u32) -> CFDictionaryRef;
    fn IOPSCopyPowerSourcesInfo() -> CFTypeRef;
    fn IOPSGetProvidingPowerSourceType(info: CFTypeRef) -> CFStringRef;
    fn IOPSCopyPowerSourcesList(info: CFTypeRef) -> CFArrayRef;
    fn IOPSGetPowerSourceDescription(info: CFTypeRef, source: CFTypeRef) -> CFDictionaryRef;
}

pub struct Assertion {
    id: Option<u32>,
    #[cfg(test)]
    fail_once: bool,
}

impl Assertion {
    #[cfg(test)]
    pub(super) fn failing_once() -> Self {
        Self {
            id: None,
            fail_once: true,
        }
    }
    pub fn acquire(mode: Mode, seconds: Option<i64>) -> Result<Self, String> {
        let kind = CFString::new(match mode {
            Mode::Display => "PreventUserIdleDisplaySleep",
            Mode::System => "PreventUserIdleSystemSleep",
        });
        let name = CFString::new(&format!("CorgiBox Keep Awake ({mode:?})"));
        let release = CFString::new("TimeoutActionRelease");
        let mut id = 0;
        let code = unsafe {
            IOPMAssertionCreateWithDescription(
                kind.as_concrete_TypeRef(),
                name.as_concrete_TypeRef(),
                null(),
                null(),
                null(),
                seconds.unwrap_or(0) as f64,
                release.as_concrete_TypeRef(),
                &mut id,
            )
        };
        if code != 0 {
            return Err(format!("未能开启保持唤醒，请重试（{code:#x}）"));
        }
        Ok(Self {
            id: Some(id),
            #[cfg(test)]
            fail_once: false,
        })
    }

    pub fn exists(&self) -> bool {
        let Some(id) = self.id else { return false };
        unsafe {
            let result = IOPMAssertionCopyProperties(id);
            if result.is_null() {
                return false;
            }
            let properties = CFDictionary::<CFString, CFType>::wrap_under_create_rule(result);
            let level = properties
                .find(&CFString::new("AssertLevel"))
                .and_then(|value| value.downcast::<CFNumber>())
                .and_then(|number| number.to_i64());
            level != Some(0)
        }
    }

    pub fn release(&mut self) -> Result<(), String> {
        #[cfg(test)]
        if std::mem::take(&mut self.fail_once) {
            return Err("模拟电源请求释放失败".into());
        }
        let Some(id) = self.id else { return Ok(()) };
        let code = unsafe { IOPMAssertionRelease(id) };
        // 自动超时后，macOS 可返回 kIOReturnBadArgument 或 kIOReturnNotFound。
        // 其余失败即便属性查询也失败，仍保留 ID，以便重试。
        let missing = matches!(code as u32, 0xe00002c2 | 0xe00002f0) && !self.exists();
        if code != 0 && !missing {
            return Err(format!("未能结束保持唤醒（{code:#x}）"));
        }
        self.id = None;
        Ok(())
    }
}

impl Drop for Assertion {
    fn drop(&mut self) {
        let _ = self.release();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Supply {
    Ac,
    Battery(u8),
    NoBattery,
}

impl Supply {
    pub fn level(self) -> Option<u8> {
        match self {
            Self::Battery(n) => Some(n),
            _ => None,
        }
    }
}

const UNAVAILABLE: &str = "无法读取电源状态，电源保护暂不可用";

fn classify(state: &str, current: Option<i64>, max: Option<i64>) -> Result<Supply, String> {
    match state {
        "AC Power" => Ok(Supply::Ac),
        "Battery Power" => {
            let max = max.filter(|v| *v > 0).ok_or(UNAVAILABLE)?;
            let current = current
                .filter(|v| (0..=max).contains(v))
                .ok_or(UNAVAILABLE)?;
            Ok(Supply::Battery(
                (100_i128 * i128::from(current) / i128::from(max)) as u8,
            ))
        }
        _ => Err(UNAVAILABLE.into()),
    }
}

fn missing_internal(provider: &str, seen_internal: bool) -> Result<Supply, String> {
    if !seen_internal && matches!(provider, "AC Power" | "UPS Power") {
        Ok(Supply::NoBattery)
    } else {
        Err(UNAVAILABLE.into())
    }
}

// 只处理内建电池。已识别过电池的 Mac 不能因一次空快照降级为无电池设备。
pub fn battery() -> Result<Supply, String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    static SEEN_INTERNAL: AtomicBool = AtomicBool::new(false);
    unsafe {
        let raw = IOPSCopyPowerSourcesInfo();
        if raw.is_null() {
            return Err(UNAVAILABLE.into());
        }
        let info = CFType::wrap_under_create_rule(raw);
        let raw = IOPSCopyPowerSourcesList(info.as_CFTypeRef());
        if raw.is_null() {
            return Err(UNAVAILABLE.into());
        }
        let list = CFArray::<CFType>::wrap_under_create_rule(raw);
        for source in list.iter() {
            let raw = IOPSGetPowerSourceDescription(info.as_CFTypeRef(), source.as_CFTypeRef());
            if raw.is_null() {
                return Err(UNAVAILABLE.into());
            }
            let props = CFDictionary::<CFString, CFType>::wrap_under_get_rule(raw);
            let string = |key| props.find(&CFString::new(key))?.downcast::<CFString>();
            if string("Type").ok_or(UNAVAILABLE)? != CFString::new("InternalBattery") {
                continue;
            }
            SEEN_INTERNAL.store(true, Ordering::Relaxed);
            let state = string("Power Source State").ok_or(UNAVAILABLE)?;
            let number = |key| {
                props
                    .find(&CFString::new(key))?
                    .downcast::<CFNumber>()?
                    .to_i64()
            };
            return classify(
                &state.to_string(),
                number("Current Capacity"),
                number("Max Capacity"),
            );
        }
        let provider = IOPSGetProvidingPowerSourceType(info.as_CFTypeRef());
        if provider.is_null() {
            return Err(UNAVAILABLE.into());
        }
        let provider = CFString::wrap_under_get_rule(provider);
        missing_internal(&provider.to_string(), SEEN_INTERNAL.load(Ordering::Relaxed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ambiguous_snapshot_is_never_treated_as_ac() {
        assert_eq!(classify("AC Power", None, None), Ok(Supply::Ac));
        assert_eq!(
            classify("Battery Power", Some(3), Some(20)),
            Ok(Supply::Battery(15))
        );
        assert!(classify("Battery Power", None, Some(100)).is_err());
        assert!(classify("Battery Power", Some(101), Some(100)).is_err());
        assert!(classify("Unknown", None, None).is_err());
        assert_eq!(missing_internal("AC Power", false), Ok(Supply::NoBattery));
        for (provider, known) in [
            ("Battery Power", false),
            ("AC Power", true),
            ("Unknown", false),
        ] {
            assert!(missing_internal(provider, known).is_err());
        }
    }
    #[test]
    #[ignore = "实机短暂申请两类电源请求"]
    fn native_roundtrip() {
        println!("电池供电电量 {:?}", battery().unwrap());
        for mode in [Mode::Display, Mode::System] {
            let mut token = Assertion::acquire(mode, Some(2)).unwrap();
            assert!(token.exists());
            std::thread::sleep(std::time::Duration::from_millis(150));
            let status = std::process::Command::new("pmset")
                .args(["-g", "assertions"])
                .output()
                .unwrap();
            let line = String::from_utf8_lossy(&status.stdout)
                .lines()
                .find(|l| l.contains(&format!("pid {}(", std::process::id())))
                .unwrap()
                .to_owned();
            println!("{line}");
            assert!(line.contains(if mode == Mode::Display {
                "PreventUserIdleDisplaySleep"
            } else {
                "PreventUserIdleSystemSleep"
            }));
            token.release().unwrap();
            token.release().unwrap();
        }
        let mut timed = Assertion::acquire(Mode::System, Some(1)).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(3));
        assert!(!timed.exists());
        timed.release().unwrap();
    }
}
