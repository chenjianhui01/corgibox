use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

#[derive(Clone, Default)]
pub struct NativeSelectionState {
    running: Arc<AtomicBool>,
}

impl NativeSelectionState {
    pub(crate) fn active(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }

    pub(crate) fn try_begin(&self) -> bool {
        self.running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub(crate) fn finish(&self) {
        self.running.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub fn start_unified_capture(app: AppHandle, mode: String) -> Result<(), String> {
    // A preview retake must not stop an unrelated recording or discard its
    // unsaved file if another selection is in progress.
    if mode == "gif" && app.state::<NativeSelectionState>().active() {
        return Err(crate::settings::language(&app)
            .pick(
                "请先结束当前截图或录制",
                "Finish the current capture or recording first",
            )
            .into());
    }
    crate::unified_capture_overlay::start_background(
        app,
        crate::unified_capture_overlay::UnifiedCaptureIntent::from_mode(&mode)?,
    );
    Ok(())
}

pub(crate) fn find_helper() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("CORGIBOX_SCREEN_CAPTURE_SELECTION_HELPER") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    let names = [
        #[cfg(target_arch = "aarch64")]
        "screen-capture-selection-aarch64-apple-darwin",
        #[cfg(target_arch = "x86_64")]
        "screen-capture-selection-x86_64-apple-darwin",
        "screen-capture-selection",
    ];
    let mut candidates = Vec::new();
    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            candidates.extend(names.iter().map(|name| directory.join(name)));
        }
    }
    // 仅调试版允许回退到源码目录，避免发布产物嵌入本机路径。
    #[cfg(debug_assertions)]
    {
        let directory = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        candidates.extend(names.iter().map(|name| directory.join(name)));
    }
    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(test)]
mod tests {
    use super::NativeSelectionState;

    #[test]
    fn allows_only_one_active_selection() {
        let state = NativeSelectionState::default();
        assert!(state.try_begin());
        assert!(!state.try_begin());
        state.finish();
        assert!(state.try_begin());
    }
}
