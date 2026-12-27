use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct SourceApp {
    pub name: Option<String>,
    pub bundle_id: Option<String>,
    pub icon_path: Option<String>,
}

impl SourceApp {
    pub fn excluded(&self, rules: &[String]) -> bool {
        [self.name.as_deref(), self.bundle_id.as_deref()]
            .into_iter()
            .flatten()
            .any(|value| {
                rules
                    .iter()
                    .any(|rule| rule.to_lowercase() == value.trim().to_lowercase())
            })
    }
}

pub fn declared_origin(origin: Option<&str>) -> Option<&str> {
    origin.map(str::trim).filter(|id| {
        id.len() <= 255
            && id.contains('.')
            && id.split('.').all(|part| {
                !part.is_empty()
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
            })
    })
}

#[test]
fn validates_declared_sources() {
    assert_eq!(
        declared_origin(Some(" com.example.Editor ")),
        Some("com.example.Editor")
    );
    for s in ["", "abc", "a..b", "com. 中文", "com/a.b", ".abc", "a."] {
        assert!(declared_origin(Some(s)).is_none());
    }
}

pub fn excluded_source(rules: &[String], origin: Option<&str>) -> bool {
    if let Some(s) = declared_origin(origin) {
        return rules.iter().any(|r| r.eq_ignore_ascii_case(s));
    }
    #[cfg(target_os = "macos")]
    return objc2::rc::autoreleasepool(|_| {
        let Some(app) = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication() else {
            return false;
        };
        SourceApp {
            name: app.localizedName().map(|s| s.to_string()),
            bundle_id: app.bundleIdentifier().map(|s| s.to_string()),
            icon_path: None,
        }
        .excluded(rules)
    });
    #[cfg(not(target_os = "macos"))]
    false
}

// 优先采用粘贴板声明的来源，未声明时才使用轮询瞬间的前台应用。
pub fn clipboard_source(icon_dir: &Path, origin: Option<&str>) -> SourceApp {
    let Some(id) = declared_origin(origin) else {
        return current_source_app(icon_dir);
    };
    objc2::rc::autoreleasepool(|_| {
        let apps = objc2_app_kit::NSRunningApplication::runningApplicationsWithBundleIdentifier(
            &objc2_foundation::NSString::from_str(id),
        );
        if let Some(app) = apps.firstObject() {
            return source_app_from_application(&app, icon_dir);
        }
        SourceApp {
            name: Some(id.into()),
            bundle_id: Some(id.into()),
            icon_path: None,
        }
    })
}

#[cfg(target_os = "macos")]
pub fn current_source_app(icon_dir: &Path) -> SourceApp {
    use objc2_app_kit::NSWorkspace;

    objc2::rc::autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let Some(application) = workspace.frontmostApplication() else {
            return SourceApp::default();
        };
        source_app_from_application(&application, icon_dir)
    })
}

#[cfg(not(target_os = "macos"))]
pub fn current_source_app(_icon_dir: &Path) -> SourceApp {
    SourceApp::default()
}

#[cfg(target_os = "macos")]
fn source_app_from_application(
    application: &objc2_app_kit::NSRunningApplication,
    icon_dir: &Path,
) -> SourceApp {
    let name = application
        .localizedName()
        .map(|value| value.to_string())
        .filter(|value| !value.trim().is_empty());
    let bundle_id = application
        .bundleIdentifier()
        .map(|value| value.to_string())
        .filter(|value| !value.trim().is_empty());
    let bundle_path = application
        .bundleURL()
        .and_then(|url| url.path())
        .map(|value| value.to_string());
    let icon_path = bundle_path
        .as_deref()
        .and_then(|path| cache_app_icon(icon_dir, bundle_id.as_deref().or(name.as_deref()), path));
    SourceApp {
        name,
        bundle_id,
        icon_path,
    }
}

#[cfg(target_os = "macos")]
fn cache_app_icon(icon_dir: &Path, app_key: Option<&str>, bundle_path: &str) -> Option<String> {
    use image::ImageFormat;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::NSString;

    let cache_name = format!(
        "{}.png",
        sanitize_filename(app_key.unwrap_or("unknown-source-app"))
    );
    let cache_path: PathBuf = icon_dir.join(cache_name);
    if cache_path.exists() {
        return Some(cache_path.display().to_string());
    }

    std::fs::create_dir_all(icon_dir).ok()?;
    let workspace = NSWorkspace::sharedWorkspace();
    let image = workspace.iconForFile(&NSString::from_str(bundle_path));
    let tiff = image.TIFFRepresentation()?;
    let decoded = image::load_from_memory_with_format(&tiff.to_vec(), ImageFormat::Tiff).ok()?;
    let thumbnail = decoded.thumbnail(64, 64);
    thumbnail.save(&cache_path).ok()?;
    Some(cache_path.display().to_string())
}

#[cfg(target_os = "macos")]
fn sanitize_filename(value: &str) -> String {
    let result: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.') {
                character
            } else {
                '-'
            }
        })
        .collect();
    if result.is_empty() {
        "unknown-source-app".to_string()
    } else {
        result
    }
}
