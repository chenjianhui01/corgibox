use regex::Regex;
use std::borrow::Cow;
use std::sync::LazyLock;

// Work only on lookup input. Never rewrite the OCR editor, clipboard or document.
pub fn term<'a>(raw: &'a str, mode: &str, style: &str) -> Option<Cow<'a, str>> {
    let raw = raw.trim();
    if mode == "direct"
        || raw.len() > 384
        || raw.chars().count() > 96
        || (style == "code" && mode != "dictionary")
    {
        return None;
    }
    let mut text = raw
        .trim_matches([
            '"', '“', '”', '‘', '’', '\'', '「', '」', '《', '》', '«', '»',
        ])
        .trim();
    let forced = mode == "dictionary";
    if text.split_whitespace().count() <= 2 && !text.ends_with("...") {
        text = text
            .trim_end_matches(['.', '。', '!', '！', ',', '，', ':', '：'])
            .trim();
    }
    if text.is_empty()
        || !text.chars().any(char::is_alphabetic)
        || text.contains([
            '\\', '@', '=', '{', '}', '<', '>', '`', '|', ';', ':', '(', ')', '[', ']',
        ])
        || text.split_whitespace().any(|w| w.contains('.'))
        || text.starts_with('-')
    {
        return None;
    }
    if text.contains('/') {
        let Some((a, b)) = text.split_once('/') else {
            return None;
        };
        if a.is_empty()
            || b.is_empty()
            || !text.chars().all(|c| c.is_alphabetic() || c == '/')
            || (!forced
                && !matches!(
                    text.to_ascii_lowercase().as_str(),
                    "read/write" | "input/output" | "i/o" | "tcp/ip" | "and/or" | "c/c++"
                ))
        {
            return None;
        }
    }
    let words = text.split_whitespace().count();
    if words > 10
        || (!forced
            && (words > 6
                || text.chars().count() > 56
                || text.contains(['?', '!', '。', '？', '！', ',', '，', '；', '：'])))
    {
        return None;
    }
    if text.contains(['\n', '\r']) {
        // Only join credible wrapped phrases, never lists or paragraphs.
        if text.lines().count() != 2
            || words > 5
            || text
                .lines()
                .any(|s| s.trim().chars().count() < 2 || s.ends_with(['.', '!', '?', '。']))
        {
            return None;
        }
    }
    let compact = text.chars().any(
        |c| matches!(c,'\u{3040}'..='\u{30ff}'|'\u{3400}'..='\u{9fff}'|'\u{ac00}'..='\u{d7af}'),
    );
    if !forced && compact && text.chars().count() > 14 {
        return None;
    }
    let normalized =
        if text.contains(['\n', '\r', '\t', '\u{a0}', '\u{3000}']) || text.contains("  ") {
            Cow::Owned(
                text.split_whitespace().collect::<Vec<_>>().join(
                    if compact
                        && !text
                            .chars()
                            .any(|c| c.is_ascii_alphabetic() || ('가'..='힣').contains(&c))
                    {
                        ""
                    } else {
                        " "
                    },
                ),
            )
        } else {
            Cow::Borrowed(text)
        };
    if !forced
        && matches!(
            normalized.to_ascii_lowercase().as_str(),
            "connection timed out" | "access denied" | "permission denied" | "not found"
        )
    {
        return None;
    }
    Some(normalized)
}

pub fn identifier_parts(term: &str) -> Option<String> {
    static PARTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([a-z0-9])([A-Z])").unwrap());
    if !term.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let parts = PARTS.replace_all(term, "$1 $2").replace('_', " ");
    (parts != term).then_some(parts)
}

// Preserve explicit OCR language; replace stale metadata when the text was edited.
pub(crate) fn detect<'a>(text: &str, hint: Option<&'a str>) -> Option<&'a str> {
    let supported = hint.filter(|s| crate::languages::catalog().contains_key(*s));
    if supported.is_some() {
        return supported;
    }
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let mut han = 0;
    let mut latin = 0;
    for c in text.chars().take(512) {
        match c {
            '\u{3040}'..='\u{30ff}' | '\u{ff66}'..='\u{ff9d}' => return Some("ja"),
            '\u{ac00}'..='\u{d7af}' | '\u{1100}'..='\u{11ff}' => return Some("ko"),
            '\u{400}'..='\u{4ff}' => return Some("ru"),
            '\u{3400}'..='\u{9fff}' => han += 1,
            'a'..='z' | 'A'..='Z' => latin += 1,
            _ => {}
        }
    }
    if han > 0 && han * 2 >= latin {
        if matches!(text, "手紙" | "大丈夫" | "勉強" | "設定") {
            return None;
        }
        return Some("zh-Hans");
    }
    if latin > 0
        && text.is_ascii()
        && (identifier_parts(text).is_some()
            || text.split_whitespace().any(|w| {
                matches!(
                    w.to_ascii_lowercase().as_str(),
                    "api"
                        | "cpu"
                        | "http"
                        | "port"
                        | "balancer"
                        | "server"
                        | "database"
                        | "cache"
                        | "tcp"
                        | "ip"
                        | "sql"
                        | "gpu"
                        | "ssh"
                        | "https"
                )
            }))
    {
        return Some("en");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directions() {
        for s in [
            "处理",
            "运行",
            "设置",
            "部署",
            "高可用",
            "数据库",
            "翻译",
            "请求",
            "开发",
            "缓存",
            "记录",
            "计算机",
        ] {
            assert_eq!(detect(s, None), Some("zh-Hans"));
        }
        for s in ["CPU usage", "port", "load balancer"] {
            assert_eq!(detect(s, Some("pl")), Some("en"));
        }
        for (text, expected) in [("かな", "ja"), ("눈", "ko"), ("мир", "ru")] {
            assert_eq!(detect(text, None), Some(expected))
        }
        for code in crate::languages::catalog().keys() {
            assert_eq!(detect("处理", Some(code)), Some(code.as_str()))
        }
        assert_eq!(detect("大丈夫", None), None);
        assert_eq!(detect("avocat", Some("ro")), None);
    }
    #[test]
    fn normalization() {
        for (source, expected) in [
            ("“charge.”", "charge"),
            ("take\n off", "take off"),
            ("take   off!", "take off"),
            ("read/write", "read/write"),
            ("high_availability", "high_availability"),
            ("getUserInfo", "getUserInfo"),
        ] {
            assert_eq!(term(source, "smart", "general").as_deref(), Some(expected));
        }
        assert_eq!(identifier_parts("getUserInfo").unwrap(), "get User Info");
        assert_eq!(
            identifier_parts("high_availability").unwrap(),
            "high availability"
        );
        for s in [
            "/usr/bin",
            "foo.txt",
            "https://a.b",
            "192.168.1.1",
            "v1.0",
            "fn f()",
            "a\nb",
        ] {
            assert!(term(s, "dictionary", "general").is_none(), "{s}");
        }
    }
}
