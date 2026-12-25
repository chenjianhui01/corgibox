use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const REPO: &str = "https://github.com/chenjianhui01/corgibox";
const LATEST: &str = "https://api.github.com/repos/chenjianhui01/corgibox/releases/latest";
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const INVALID: &str = "GitHub 返回的版本信息无效，请查看发布页";
const LIMIT: usize = 512 * 1024;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    published_at: chrono::DateTime<chrono::Utc>,
    body: Option<String>,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
    size: u64,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    latest_version: String,
    available: bool,
    published_at: Option<chrono::DateTime<chrono::Utc>>,
    retry_at: Option<i64>,
    notes: String,
    arch: &'static str,
    package: Option<Package>,
}

#[derive(Serialize, Debug, Clone)]
pub struct Package {
    name: String,
    size: u64,
}

fn native_arch() -> &'static str {
    // 在 Apple 芯片上运行 Intel 版时，仍推荐原生 arm64 安装包。
    if cfg!(target_arch = "aarch64")
        || std::process::Command::new("/usr/sbin/sysctl")
            .args(["-n", "hw.optional.arm64"])
            .output()
            .is_ok_and(|r| r.status.success() && r.stdout.trim_ascii() == b"1")
    {
        "arm64"
    } else {
        "x86_64"
    }
}

fn stable_version(raw: &str) -> Result<semver::Version, String> {
    let version = semver::Version::parse(raw).map_err(|_| INVALID)?;
    if !version.pre.is_empty() || !version.build.is_empty() {
        return Err(INVALID.into());
    }
    Ok(version)
}

fn compare_release(current: &str, data: &[u8], arch: &'static str) -> Result<UpdateInfo, String> {
    let release: Release = serde_json::from_slice(data).map_err(|_| INVALID)?;
    if release.draft || release.prerelease {
        return Err(INVALID.into());
    }
    let version = stable_version(release.tag_name.strip_prefix('v').ok_or(INVALID)?)?;
    let installed = semver::Version::parse(current).map_err(|_| "无法读取当前应用版本")?;
    let name = format!("CorgiBox-v{version}-macos-{arch}.dmg");
    let package = release
        .assets
        .into_iter()
        .find(|a| a.state == "uploaded" && a.name == name && a.size > 0)
        .map(|a| Package {
            name: a.name,
            size: a.size,
        });
    Ok(UpdateInfo {
        available: version.cmp_precedence(&installed).is_gt(),
        latest_version: version.to_string(),
        published_at: Some(release.published_at),
        retry_at: None,
        notes: release
            .body
            .unwrap_or_default()
            .trim()
            .chars()
            .take(4000)
            .collect(),
        arch,
        package,
    })
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "检查更新超时，请稍后重试".into()
    } else {
        "无法连接 GitHub，请检查网络后重试".into()
    }
}

fn response_error(status: StatusCode, headers: &reqwest::header::HeaderMap) -> &'static str {
    match status {
        _ if limited(status, headers) => "GitHub 请求已达上限，请稍后重试",
        StatusCode::NOT_FOUND => {
            "未找到公开发行版，仓库可能尚未公开。可在浏览器中登录 GitHub 后查看"
        }
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => {
            "GitHub 拒绝访问，请确认仓库权限或稍后重试"
        }
        _ => "GitHub 更新服务暂时不可用，请稍后重试",
    }
}

fn limited(status: StatusCode, headers: &reqwest::header::HeaderMap) -> bool {
    status == StatusCode::TOO_MANY_REQUESTS
        || (status == StatusCode::FORBIDDEN
            && (headers.contains_key("retry-after")
                || headers
                    .get("x-ratelimit-remaining")
                    .is_some_and(|v| v == "0")))
}

fn retry_at(headers: &reqwest::header::HeaderMap, now: i64) -> i64 {
    let number = |name: &str| headers.get(name)?.to_str().ok()?.parse::<i64>().ok();
    let after = number("retry-after").map(|v| now.saturating_add(v));
    let reset = number("x-ratelimit-reset").filter(|_| {
        headers
            .get("x-ratelimit-remaining")
            .is_none_or(|v| v == "0")
    });
    [after, reset]
        .into_iter()
        .flatten()
        .filter(|v| *v > now)
        .max()
        .unwrap_or(now + 60)
        .min(now + 86400)
}

// 不跟随重定向。仅接受本仓库正式版标签，绝不把 Location 作为网络或浏览器目标。
fn page_release(location: &str, retry: i64) -> Result<UpdateInfo, String> {
    let raw = location
        .strip_prefix(&format!("{REPO}/releases/tag/v"))
        .or_else(|| location.strip_prefix("/chenjianhui01/corgibox/releases/tag/v"))
        .ok_or(INVALID)?;
    let version = stable_version(raw)?;
    let installed = semver::Version::parse(CURRENT).map_err(|_| "无法读取当前应用版本")?;
    Ok(UpdateInfo {
        available: version.cmp_precedence(&installed).is_gt(),
        latest_version: version.to_string(),
        published_at: None,
        retry_at: Some(retry),
        notes: String::new(),
        arch: native_arch(),
        package: None,
    })
}

async fn check_page(client: &reqwest::Client, retry: i64) -> Result<UpdateInfo, String> {
    let response = client
        .get(AboutLink::Releases.url(None)?)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(network_error)?;
    if matches!(
        response.status(),
        StatusCode::MOVED_PERMANENTLY
            | StatusCode::FOUND
            | StatusCode::SEE_OTHER
            | StatusCode::TEMPORARY_REDIRECT
            | StatusCode::PERMANENT_REDIRECT
    ) {
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|s| s.to_str().ok())
            .ok_or(INVALID)?;
        return page_release(location, retry);
    }
    Err(response_error(response.status(), response.headers()).into())
}

struct RateLimit {
    until: i64,
    // 备用页也有访问成本。短期内复用结果，避免连续点击时重复请求。
    cached: Option<(i64, Result<UpdateInfo, String>)>,
}

static RATE_LIMIT: std::sync::Mutex<RateLimit> = std::sync::Mutex::new(RateLimit {
    until: 0,
    cached: None,
});

impl RateLimit {
    fn active(&mut self, now: i64) -> Option<i64> {
        if now >= self.until || self.until > now + 86400 {
            self.cached = None;
            self.until = 0;
            return None;
        }
        Some(self.until)
    }
}

async fn fallback(client: &reqwest::Client, until: i64) -> Result<UpdateInfo, String> {
    let result = check_page(client, until).await.map_err(|reason| {
        let time = chrono::DateTime::from_timestamp(until, 0)
            .unwrap()
            .with_timezone(&chrono::Local)
            .format("%m-%d %H:%M:%S");
        format!("GitHub API 请求已达上限，{time} 后可重试。备用查询未成功。{reason}")
    });
    let mut state = RATE_LIMIT.lock().unwrap();
    if state.until == until {
        state.cached = Some((chrono::Utc::now().timestamp() + 60, result.clone()));
    }
    result
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateInfo, String> {
    let client = reqwest::Client::builder()
        .user_agent("CorgiBox")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(network_error)?;
    let now = chrono::Utc::now().timestamp();
    let until = {
        let mut state = RATE_LIMIT.lock().unwrap();
        let active = state.active(now);
        if let Some((expires, cached)) = &state.cached {
            if now < *expires {
                return cached.clone();
            }
        }
        active
    };
    if let Some(until) = until {
        return fallback(&client, until).await;
    }
    let mut response = client
        .get(LATEST)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(network_error)?;
    if limited(response.status(), response.headers()) {
        let until = retry_at(response.headers(), chrono::Utc::now().timestamp());
        RATE_LIMIT.lock().unwrap().until = until;
        return fallback(&client, until).await;
    }
    if response.status() != StatusCode::OK {
        return Err(response_error(response.status(), response.headers()).into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if data.len() + chunk.len() > LIMIT {
            return Err(INVALID.into());
        }
        data.extend_from_slice(&chunk);
    }
    compare_release(CURRENT, &data, native_arch())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AboutLink {
    Project,
    Releases,
    Download,
    Issues,
    Feedback,
}

impl AboutLink {
    // 仅拼接固定仓库和已校验的正式版本，忽略 API 返回的所有外部 URL。
    fn url(&self, version: Option<&str>) -> Result<String, String> {
        Ok(match self {
            Self::Project => REPO.into(),
            Self::Releases => format!("{REPO}/releases/latest"),
            Self::Download => format!("{REPO}/releases/tag/v{}",stable_version(version.ok_or(INVALID)?)?),
            Self::Issues => format!("{REPO}/issues"),
            Self::Feedback => format!("mailto:hicorgihome@163.com?subject=CorgiBox%20v{CURRENT}%20%E9%97%AE%E9%A2%98%E5%8F%8D%E9%A6%88"),
        })
    }
}

// 只允许打开随安装包签名的固定文本，不接受前端提供的路径或程序名。
#[tauri::command]
pub async fn open_license_notices(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let dir = app
        .path()
        .resource_dir()
        .map_err(|_| "无法定位应用资源目录")?;
    let file = dir.join("THIRD_PARTY_NOTICES.txt");
    #[cfg(debug_assertions)]
    let file = if file.is_file() {
        file
    } else {
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("THIRD_PARTY_NOTICES.txt")
    };
    tauri::async_runtime::spawn_blocking(move || {
        if !file.is_file() {
            return Err("找不到第三方许可文件，请重新安装柯基盒".to_owned());
        }
        let ok = std::process::Command::new("/usr/bin/open")
            .args(["-b", "com.apple.TextEdit"])
            .arg(file)
            .status()
            .is_ok_and(|s| s.success());
        if ok {
            Ok(())
        } else {
            Err("无法打开第三方许可文件，可在应用包 Contents/Resources 中查看 THIRD_PARTY_NOTICES.txt".to_owned())
        }
    })
    .await
    .map_err(|_| "打开第三方许可文件失败，请重试".to_owned())?
}

#[tauri::command]
pub async fn open_about_link(link: AboutLink, version: Option<String>) -> Result<(), String> {
    let url = link.url(version.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || {
        let ok = std::process::Command::new("/usr/bin/open")
            .arg(&url)
            .status()
            .is_ok_and(|s| s.success());
        if ok {
            Ok(())
        } else {
            Err(match link {
                AboutLink::Feedback => {
                    "无法打开邮件客户端，请将反馈发送至 hicorgihome@163.com".to_owned()
                }
                _ => format!("无法打开浏览器，请访问 {url}"),
            })
        }
    })
    .await
    .map_err(|_| "无法打开链接，请稍后重试".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn sample() -> Value {
        json!({
            "tag_name":"v0.10.0","draft":false,"prerelease":false,
            "published_at":"2026-01-01T00:00:00Z","body":"## 改动\n- 支持 Intel",
            "html_url":"file:///tmp/ignored",
            "assets":[
                {"name":"CorgiBox-v0.10.0-macos-arm64.dmg.sha256","state":"uploaded","size":99},
                {"name":"CorgiBox-v0.10.0-macos-arm64.dmg","state":"uploaded","size":23000},
                {"name":"CorgiBox-v0.10.0-macos-x86_64.dmg","state":"uploaded","size":54000}
            ]
        })
    }

    #[test]
    fn release_metadata_matches_exact_native_asset() {
        let data = sample().to_string();
        for (arch, size) in [("arm64", 23000), ("x86_64", 54000)] {
            let result = compare_release("0.2.19", data.as_bytes(), arch).unwrap();
            assert!(result.available);
            assert_eq!(result.latest_version, "0.10.0");
            assert_eq!(result.package.unwrap().size, size);
            assert!(result.notes.contains("支持 Intel"));
        }
        for current in ["0.10.0", "1.0.0"] {
            assert!(
                !compare_release(current, data.as_bytes(), "arm64")
                    .unwrap()
                    .available
            );
        }
    }

    #[test]
    fn missing_or_incomplete_asset_still_offers_release_page() {
        let mut release = sample();
        for (field, value) in [
            ("state", json!("starter")),
            ("size", json!(0)),
            ("name", json!("CorgiBox-v0.9.0-macos-arm64.dmg")),
        ] {
            release["assets"][1][field] = value;
            let info = compare_release("0.2.19", release.to_string().as_bytes(), "arm64").unwrap();
            assert!(info.available && info.package.is_none());
            release = sample();
        }
    }

    #[test]
    fn only_stable_official_tags_and_fixed_links() {
        for invalid in [
            "0.2.20",
            "v1.0",
            "v1.0.0-rc.1",
            "v1.0.0+dev",
            "v1.0.0/../../evil",
            "",
        ] {
            let mut release = sample();
            release["tag_name"] = json!(invalid);
            assert!(compare_release(CURRENT, release.to_string().as_bytes(), "arm64").is_err());
        }
        for flag in ["draft", "prerelease"] {
            let mut release = sample();
            release[flag] = json!(true);
            assert!(compare_release(CURRENT, release.to_string().as_bytes(), "arm64").is_err());
        }
        assert!(compare_release(CURRENT, b"<html/>", "arm64").is_err());
        assert!(AboutLink::Download.url(Some("1.0.0/../evil")).is_err());
        assert_eq!(
            AboutLink::Download.url(Some("0.2.20")).unwrap(),
            format!("{REPO}/releases/tag/v0.2.20")
        );
        assert_eq!(AboutLink::Project.url(None).unwrap(), REPO);
        assert_eq!(
            AboutLink::Releases.url(None).unwrap(),
            format!("{REPO}/releases/latest")
        );
        assert_eq!(
            AboutLink::Issues.url(None).unwrap(),
            format!("{REPO}/issues")
        );
        assert!(AboutLink::Feedback.url(None).unwrap().contains(&format!(
            "mailto:hicorgihome@163.com?subject=CorgiBox%20v{CURRENT}"
        )));
    }

    #[test]
    fn limited_requests_use_reset_and_retry_headers() {
        let mut h = reqwest::header::HeaderMap::new();
        assert!(!limited(StatusCode::FORBIDDEN, &h));
        assert_eq!(retry_at(&h, 1000), 1060);
        h.insert("x-ratelimit-remaining", "0".parse().unwrap());
        h.insert("x-ratelimit-reset", "1234".parse().unwrap());
        assert_eq!(retry_at(&h, 1000), 1234);
        h.insert("retry-after", "300".parse().unwrap());
        assert_eq!(retry_at(&h, 1000), 1300);
        assert!(!limited(StatusCode::NOT_FOUND, &h));
        h.insert("retry-after", "invalid".parse().unwrap());
        h.insert("x-ratelimit-remaining", "10".parse().unwrap());
        assert_eq!(retry_at(&h, 1000), 1060);
        let mut state = RateLimit {
            until: 1234,
            cached: Some((1300, Err(INVALID.into()))),
        };
        assert_eq!(state.active(1233), Some(1234));
        assert_eq!(state.active(1234), None);
        assert!(state.cached.is_none());
    }

    #[test]
    fn fallback_accepts_only_official_release_redirects() {
        for prefix in [REPO, "/chenjianhui01/corgibox"] {
            let result = page_release(&format!("{prefix}/releases/tag/v99.3.0"), 1010).unwrap();
            assert!(result.available && result.package.is_none() && result.published_at.is_none());
            assert_eq!(result.retry_at, Some(1010));
            assert_eq!(result.latest_version, "99.3.0");
            assert!(
                !page_release(&format!("{prefix}/releases/tag/v{CURRENT}"), 1010)
                    .unwrap()
                    .available
            );
        }
        for path in [
            "https://example.com/chenjianhui01/corgibox/releases/tag/v1.2.3",
            "/login",
            "//example.com",
            "/chenjianhui01/corgibox-example/releases/tag/v1.0.0",
            "/chenjianhui01/corgibox/releases/tag/v1.0.0-beta",
            "/chenjianhui01/corgibox/releases/tag/v1.2.3?next=evil",
        ] {
            assert!(page_release(path, 1010).is_err());
        }
    }

    #[test]
    fn unavailable_is_not_up_to_date() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert!(response_error(StatusCode::NOT_FOUND, &headers).contains("公开"));
        assert!(response_error(StatusCode::FORBIDDEN, &headers).contains("权限"));
        headers.insert("x-ratelimit-remaining", "0".parse().unwrap());
        for status in [StatusCode::TOO_MANY_REQUESTS, StatusCode::FORBIDDEN] {
            assert!(response_error(status, &headers).contains("上限"));
        }
    }

    #[test]
    #[ignore = "用本地 GitHub Release 响应验证两个架构"]
    fn release_fixture() {
        let data = std::fs::read(std::env::var("CORGIBOX_RELEASE_FIXTURE").unwrap()).unwrap();
        for arch in ["arm64", "x86_64"] {
            let release = compare_release("0.2.18", &data, arch).unwrap();
            let package = release.package.unwrap();
            println!(
                "{} {} {}",
                release.latest_version, package.name, package.size
            );
            assert!(release.available && package.size > 0);
        }
    }
}
