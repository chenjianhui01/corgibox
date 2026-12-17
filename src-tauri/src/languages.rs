use serde::Deserialize;
use std::{collections::BTreeMap, sync::OnceLock};

#[derive(Deserialize)]
pub struct Language {
    pub english: String,
    pub vision: String,
}

pub fn catalog() -> &'static BTreeMap<String, Language> {
    static LANGUAGES: OnceLock<BTreeMap<String, Language>> = OnceLock::new();
    LANGUAGES.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/lib/languages.json"))
            .expect("invalid bundled language catalog")
    })
}

pub fn vision_languages(request: Option<&[String]>) -> Result<Vec<String>, String> {
    if let Some(languages) = request.filter(|l| !l.is_empty()) {
        return languages
            .iter()
            .map(|id| {
                catalog()
                    .iter()
                    .find(|(code, lang)| *code == id || lang.vision == *id)
                    .map(|(_, lang)| lang.vision.clone())
                    .ok_or_else(|| "不支持指定的 OCR 语言".to_string())
            })
            .collect();
    }
    let mut all: Vec<_> = catalog().values().map(|l| l.vision.clone()).collect();
    all.sort_by_key(|lang| match lang.as_str() {
        "zh-Hans" => 0,
        "zh-Hant" => 1,
        "en-US" => 2,
        "ja-JP" => 3,
        "ko-KR" => 4,
        _ => 5,
    });
    Ok(all)
}
