//! 窗口和图像在同一次 AppKit 更新中缩放，透明 WebView 只绘制控件和提示。
use crate::storage::Database;
use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{
    NSAutoresizingMaskOptions as Mask, NSImage, NSImageScaling, NSImageView, NSView, NSWindow,
    NSWindowOrderingMode,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};

const IMAGE_TAG: isize = 0x434250;

fn with_window<T: Send + 'static>(
    window: WebviewWindow,
    f: impl FnOnce(&NSWindow, &NSView) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if !window.label().starts_with("pin-") {
        return Err("仅适用于贴图窗口".into());
    }
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let app = window.app_handle().clone();
    app.run_on_main_thread(move || {
        let apply = || {
            let ptr = window.ns_window().map_err(|e| e.to_string())?;
            // 仅在主线程持有窗口句柄期间访问 AppKit，不跨线程传递原生指针。
            let native = unsafe { (ptr as *const NSWindow).as_ref() }.ok_or("贴图窗口已关闭")?;
            let root = native.contentView().ok_or("贴图窗口已关闭")?;
            f(native, &root)
        };
        let _ = tx.send(apply());
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| "贴图窗口响应超时".to_string())?
}

#[derive(Serialize)]
pub struct PinImage {
    path: String,
    width: u32,
    height: u32,
}

#[tauri::command]
pub fn load_pin_image(window: WebviewWindow, id: String, reload: bool) -> Result<PinImage, String> {
    if window.label() != format!("pin-{}", crate::windows::sanitize_label(&id)) {
        return Err("贴图记录不匹配".into());
    }
    // 只读取包含遮挡的已渲染版本，失败时同步移除旧图。
    let result = window.state::<Database>().rendered_image(&id);
    with_window(window, move |_, root| {
        let existing = root.viewWithTag(IMAGE_TAG);
        let load = || {
            let record = result?;
            if !std::path::Path::new(&record.path).is_file() {
                return Err("贴图文件不存在".to_string());
            }
            if reload || existing.is_none() {
                let image = NSImage::initWithContentsOfFile(
                    NSImage::alloc(),
                    &NSString::from_str(&record.path),
                )
                .ok_or("图片加载失败，请重新贴图")?;
                let view =
                    NSImageView::imageViewWithImage(&image, MainThreadMarker::new().unwrap());
                view.setTag(IMAGE_TAG);
                view.setTranslatesAutoresizingMaskIntoConstraints(true);
                view.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
                view.setAutoresizingMask(Mask::ViewWidthSizable | Mask::ViewHeightSizable);
                view.setFrame(
                    existing
                        .as_ref()
                        .map_or_else(|| root.bounds(), |v| v.frame()),
                );
                root.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Below, None);
                if let Some(old) = &existing {
                    old.removeFromSuperview();
                }
            }
            Ok(PinImage {
                path: record.path,
                width: record.width,
                height: record.height,
            })
        };
        let loaded = load();
        if loaded.is_err() {
            if let Some(old) = existing {
                old.removeFromSuperview();
            }
        }
        loaded
    })
}

#[derive(Deserialize)]
pub struct PinFrame {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Deserialize)]
pub struct Content {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
}

#[derive(Serialize)]
pub struct PinViewport {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

// 屏幕坐标为可用区域左上角起算的物理像素。图片布局相对窗口，单位为逻辑点。
#[tauri::command]
pub fn pin_viewport(
    window: WebviewWindow,
    frame: Option<PinFrame>,
    content: Option<Content>,
    fit: bool,
) -> Result<Option<PinViewport>, String> {
    with_window(window, move |native, root| {
        let screen = native.screen().ok_or("贴图所在屏幕不可用")?;
        let area = screen.visibleFrame();
        let scale = native.backingScaleFactor();
        let top = area.origin.y + area.size.height;
        if frame.is_none() && content.is_none() && !fit {
            let rect = native.frame();
            return Ok(Some(PinViewport {
                x: (rect.origin.x - area.origin.x) * scale,
                y: (top - rect.origin.y - rect.size.height) * scale,
                width: area.size.width * scale,
                height: area.size.height * scale,
                scale,
            }));
        }
        let image = root.viewWithTag(IMAGE_TAG).ok_or("贴图尚未加载")?;
        if let Some(f) = frame {
            let rect = NSRect::new(
                NSPoint::new(area.origin.x + f.x / scale, top - (f.y + f.h) / scale),
                NSSize::new(f.w / scale, f.h / scale),
            );
            if native.frame() != rect {
                native.setFrame_display(rect, false);
            }
        }
        let bounds = root.bounds();
        let layout = if let Some(c) = content {
            let y = if root.isFlipped() {
                c.top
            } else {
                bounds.size.height - c.top - c.height
            };
            NSRect::new(NSPoint::new(c.left, y), NSSize::new(c.width, c.height))
        } else {
            bounds
        };
        image.setFrame(layout);
        Ok(None)
    })
}

// 小贴图的提示使用不接收鼠标事件的子面板，不改变贴图的尺寸或焦点。
#[tauri::command]
pub fn pin_notice(window: WebviewWindow, message: String) -> Result<(), String> {
    use objc2::{rc::Retained, MainThreadOnly};
    use objc2_app_kit::{
        NSBackingStoreType, NSBox, NSBoxType, NSColor, NSPanel, NSTextField, NSTitlePosition,
        NSWindowStyleMask,
    };
    const NOTICE_TAG: isize = 0x43424e;
    with_window(window, move |native, _| {
        let existing = native.childWindows().and_then(|children| {
            children.iter().find_map(|child| {
                let label = child
                    .contentView()?
                    .viewWithTag(NOTICE_TAG)?
                    .downcast::<NSTextField>()
                    .ok()?;
                Some((child, label))
            })
        });
        if message.is_empty() {
            if let Some((panel, _)) = existing {
                native.removeChildWindow(&panel);
                panel.orderOut(None);
            }
            return Ok(());
        }
        let screen = native.screen().ok_or("贴图所在屏幕不可用")?.visibleFrame();
        let mtm = MainThreadMarker::new().unwrap();
        let fresh = existing.is_none();
        let (panel, label) = existing.unwrap_or_else(|| {
            let frame = NSRect::new(NSPoint::ZERO, NSSize::new(62.0, 26.0));
            let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
                NSPanel::alloc(mtm),
                frame,
                NSWindowStyleMask::NonactivatingPanel,
                NSBackingStoreType::Buffered,
                false,
            );
            // 生命周期由父窗口和 Retained 管理。
            unsafe { panel.setReleasedWhenClosed(false) };
            panel.setOpaque(false);
            panel.setBackgroundColor(Some(&NSColor::clearColor()));
            panel.setHasShadow(false);
            panel.setHidesOnDeactivate(false);
            panel.setIgnoresMouseEvents(true);
            let background = NSBox::initWithFrame(NSBox::alloc(mtm), frame);
            background.setBoxType(NSBoxType::Custom);
            background.setTitlePosition(NSTitlePosition::NoTitle);
            background.setContentViewMargins(NSSize::ZERO);
            background.setCornerRadius(8.0);
            background.setBorderWidth(0.0);
            background.setFillColor(&NSColor::colorWithSRGBRed_green_blue_alpha(
                0.08, 0.09, 0.1, 0.88,
            ));
            let label = NSTextField::labelWithString(&NSString::from_str(""), mtm);
            label.setTag(NOTICE_TAG);
            label.setTextColor(Some(&NSColor::whiteColor()));
            background.addSubview(&label);
            panel.setContentView(Some(&background));
            (Retained::into_super(panel), label)
        });
        label.setStringValue(&NSString::from_str(&message));
        label.sizeToFit();
        let size = label.frame().size;
        let width = (size.width + 20.0).clamp(54.0, 360.0);
        let height = size.height + 10.0;
        let pin = native.frame();
        let left = pin.origin.x;
        let bottom = pin.origin.y;
        let right = left + pin.size.width;
        let top = bottom + pin.size.height;
        let (mut x, mut y) = (left + (pin.size.width - width) * 0.5, bottom - height - 6.0);
        if y < screen.origin.y {
            y = top + 6.0;
            if y + height > screen.origin.y + screen.size.height {
                x = if right + 6.0 + width <= screen.origin.x + screen.size.width {
                    right + 6.0
                } else {
                    left - width - 6.0
                };
                y = bottom + (pin.size.height - height) * 0.5;
            }
        }
        x = x
            .round()
            .max(screen.origin.x)
            .min(screen.origin.x + screen.size.width - width);
        y = y
            .round()
            .max(screen.origin.y)
            .min(screen.origin.y + screen.size.height - height);
        panel.setFrame_display(
            NSRect::new(NSPoint::new(x, y), NSSize::new(width, height)),
            false,
        );
        label.setFrame(NSRect::new(
            NSPoint::new((width - size.width).max(0.0) * 0.5, 5.0),
            NSSize::new(size.width.min(width), size.height),
        ));
        if fresh {
            // 新建的独立提示面板只挂到当前贴图，不参与事件处理。
            unsafe { native.addChildWindow_ordered(&panel, NSWindowOrderingMode::Above) };
        }
        Ok(())
    })
}
