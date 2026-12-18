use serde::{Deserialize, Serialize};
use std::time::Duration;

const MANIFEST: &str = "https://www.corgi2hub.cn/corgibox/latest.json";
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const INVALID: &str = "官网返回的版本信息无效，请稍后重试";
const LIMIT: usize = 4096;

#[derive(Deserialize)]
struct Release {
    version: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    latest_version: String,
    available: bool,
}

fn compare_release(current: &str, data: &[u8]) -> Result<UpdateInfo, String> {
    let release: Release = serde_json::from_slice(data).map_err(|_| INVALID)?;
    let version = semver::Version::parse(&release.version).map_err(|_| INVALID)?;
    if !version.pre.is_empty() || !version.build.is_empty() {
        return Err(INVALID.into());
    }
    let installed = semver::Version::parse(current).map_err(|_| "无法读取当前应用版本")?;
    Ok(UpdateInfo {
        available: version.cmp_precedence(&installed).is_gt(),
        latest_version: release.version,
    })
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "检查更新超时，请稍后重试".into()
    } else {
        "无法连接柯基盒官网，请检查网络后重试".into()
    }
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateInfo, String> {
    let mut response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(network_error)?
        .get(MANIFEST)
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .send()
        .await
        .map_err(network_error)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err("更新服务暂时不可用，请稍后重试".into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if data.len() + chunk.len() > LIMIT {
            return Err(INVALID.into());
        }
        data.extend_from_slice(&chunk);
    }
    compare_release(CURRENT, &data)
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AboutLink {
    Website,
    Download,
    Feedback,
}

impl AboutLink {
    // 只打开固定目标。服务器和前端都不能指定外部 URL。
    fn url(&self) -> String {
        match self {
            Self::Website => "https://www.corgi2hub.cn/corgibox/".into(),
            Self::Download => "https://www.corgi2hub.cn/corgibox/#install".into(),
            Self::Feedback => format!("mailto:hicorgihome@163.com?subject=CorgiBox%20v{CURRENT}%20%E9%97%AE%E9%A2%98%E5%8F%8D%E9%A6%88"),
        }
    }
}

#[tauri::command]
pub async fn open_about_link(link: AboutLink) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ok = std::process::Command::new("/usr/bin/open")
            .arg(link.url())
            .status()
            .is_ok_and(|s| s.success());
        if ok {
            Ok(())
        } else {
            Err(match link {
                AboutLink::Feedback => "无法打开邮件客户端，请将反馈发送至 hicorgihome@163.com",
                AboutLink::Website | AboutLink::Download => {
                    "无法打开浏览器，请访问 www.corgi2hub.cn/corgibox/"
                }
            }
            .to_owned())
        }
    })
    .await
    .map_err(|_| "无法打开链接，请重试")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_newer_stable_versions_are_offered() {
        for (version, available) in [
            ("0.2.9", false),
            ("0.2.15", false),
            ("0.2.16", true),
            ("0.10.0", true),
            ("1.0.0", true),
        ] {
            let body =
                serde_json::json!({"version":version,"url":"file:///tmp/ignored"}).to_string();
            let info = compare_release("0.2.15", body.as_bytes()).unwrap();
            assert_eq!(info.available, available);
            assert_eq!(info.latest_version, version);
        }
        for version in ["1.0", "v1.0.0", "1.0.0-rc.1", "1.0.0+dev", ""] {
            let body = serde_json::json!({"version":version}).to_string();
            assert!(compare_release("0.2.15", body.as_bytes()).is_err());
        }
        assert!(compare_release(CURRENT, b"<html/>").is_err());
        assert!(AboutLink::Feedback
            .url()
            .starts_with("mailto:hicorgihome@163.com?subject="));
        assert!(AboutLink::Feedback.url().contains(CURRENT));
    }

    #[test]
    #[ignore = "手动联网验证官网版本文件"]
    fn live_manifest() {
        let result = tauri::async_runtime::block_on(check_for_updates()).unwrap();
        println!(
            "官网最新版本 {}，有可用更新 {}",
            result.latest_version, result.available
        );
    }
}
