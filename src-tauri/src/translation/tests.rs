use super::{
    decrypt_api_key_with_key, encrypt_api_key_with_key, messages_endpoint, normalize_model_config,
    normalize_translation_style, process_sse_line, resolve_direction, translation_system_prompt,
    TranslationDirection,
};
use crate::storage::TranslationModelConfig;
use base64::{engine::general_purpose::STANDARD, Engine as _};

const TEST_CREDENTIAL: &str = "fixture-only";
const TEST_ENDPOINT: &str = "https://model.example/v1";

#[test]
fn appends_anthropic_messages_path_once() {
    assert_eq!(
        messages_endpoint("https://api.deepseek.com/anthropic").unwrap(),
        "https://api.deepseek.com/anthropic/v1/messages"
    );
    assert_eq!(
        messages_endpoint("https://api.deepseek.com/anthropic/v1/messages").unwrap(),
        "https://api.deepseek.com/anthropic/v1/messages"
    );
}

#[test]
fn rejects_non_local_plain_http() {
    assert!(messages_endpoint("http://example.com").is_err());
    assert!(messages_endpoint("http://127.0.0.1:11434").is_ok());
}

#[test]
fn all_languages_and_preferences_resolve_without_relabeling_the_source() {
    let mut config = TranslationModelConfig::default();
    assert_eq!(
        resolve_direction(&config, Some("zh-Hant"), None)
            .unwrap()
            .1
            .code,
        "en"
    );
    assert_eq!(
        resolve_direction(&config, Some("en-US"), None)
            .unwrap()
            .1
            .code,
        "zh-Hans"
    );
    config.chinese_target = "ja".into();
    config.foreign_target = "ko".into();
    for source in [Some("ja"), Some("ko"), None] {
        assert_eq!(
            resolve_direction(&config, source, None).unwrap().1.code,
            "ko"
        );
    }
    assert_eq!(
        resolve_direction(&config, Some("zh-Hans"), None)
            .unwrap()
            .1
            .code,
        "ja"
    );
    config.target_language = "fr".into();
    assert_eq!(
        resolve_direction(&config, Some("zh-Hans"), None)
            .unwrap()
            .1
            .code,
        "fr"
    );
    assert_eq!(crate::languages::catalog().len(), 11);
    for source in crate::languages::catalog().keys() {
        for target in crate::languages::catalog().keys() {
            let choice = TranslationDirection::Pair {
                source: source.clone(),
                target: target.clone(),
            };
            let (s, t) = resolve_direction(&config, None, Some(&choice)).unwrap();
            assert_eq!(s, Some(source.as_str()));
            assert_eq!(t.code, target);
            assert!(!t.display_name.is_empty());
        }
    }
}
#[test]
fn take_off_output_limit_keeps_only_complete_records() {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    let official = super::messages_endpoint("https://api.deepseek.com/anthropic").unwrap();
    assert_eq!(
        super::lookup_thinking(&official, true),
        Some(serde_json::json!({"type":"disabled"}))
    );
    assert!(super::lookup_thinking(&official, false).is_none());
    assert!(super::lookup_thinking("https://example.com/anthropic/v1/messages", true).is_none());
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let config = TranslationModelConfig {
        base_url: format!("http://{}", listener.local_addr().unwrap()),
        api_key: TEST_CREDENTIAL.into(),
        ..Default::default()
    };
    let server = std::thread::spawn(move || {
        for (index,output) in [
                "{\"translation\":\"起飞\"}\n{\"meaning\":\"起飞\",\"scenario\":\"航空\"}\n{\"meaning\":\"脱",
                "{\"translation\":\"起飞\"}",
                "{\"translation\":\"起",
                "plain unfinished text",
                r#"{"translation":"起飞"}"#,
                r#"{"translation":"起飞"}"#,
                "{\"translation\":\"起飞\"}\n{broken}",
            ].into_iter().enumerate(){
                let (mut socket,_)=listener.accept().unwrap();
                let mut reader=BufReader::new(&socket);
                let mut length=0;
                for line in reader.by_ref().lines(){
                    let line=line.unwrap().to_lowercase();
                    if line.is_empty(){break}
                    if let Some(n)=line.strip_prefix("content-length:"){length=n.trim().parse().unwrap();}
                }
                let mut buffer=vec![0;length];
                reader.read_exact(&mut buffer).unwrap();
                let request:serde_json::Value=serde_json::from_slice(&buffer).unwrap();
                assert!(request["messages"][0]["content"].as_str().unwrap().contains("take off"));
                assert_eq!(request["max_tokens"],4096);
                let mut data=String::new();
                for (kind,content) in [("thinking_delta","ignored"),("text_delta",output)]{
                    let event=serde_json::json!({"type":"content_block_delta","delta":{"type":kind,"text":content}});
                    data.push_str(&format!("data: {event}\n\n"));
                }
                if index<4 { data.push_str("data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"max_tokens\"}}\n\ndata: {\"type\":\"message_stop\"}\n\n");
                } else if index==6 { data.push_str("data: {\"type\":\"message_stop\"}\n\n"); }
                let missing=if index==5{40}else{0};
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",data.len()+missing,data).unwrap();
            }
    });
    let service = super::TranslationService {
        client: reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap(),
    };
    for i in 0..7 {
        let result = tauri::async_runtime::block_on(service.translate_stream(
            "take off",
            Some("en"),
            &config,
            None,
            "general",
            &mut |_, _| {},
        ));
        if matches!(i, 2 | 3) {
            assert!(result.err().unwrap().contains("未返回完整释义"));
        } else {
            let entry = result.unwrap();
            assert!(entry.truncated);
            assert_eq!(entry.translated_text, "起飞");
            if i == 0 {
                assert_eq!(entry.dictionary.unwrap().meanings.len(), 1);
            } else {
                assert!(entry.dictionary.is_none());
            }
        }
    }
    server.join().unwrap();
}

#[test]
fn streams_all_language_targets_through_local_messages_api() {
    for mode in ["direct", "smart", "dictionary"] {
        check_language_stream(mode);
    }
}

fn check_language_stream(mode: &'static str) {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let config = TranslationModelConfig {
        base_url: format!("http://{}", listener.local_addr().unwrap()),
        api_key: TEST_CREDENTIAL.into(),
        translation_mode: mode.into(),
        ..Default::default()
    };
    let server = std::thread::spawn(move || {
        for lang in crate::languages::catalog().values() {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&socket);
            let mut length = 0;
            for line in reader.by_ref().lines() {
                let line = line.unwrap().to_ascii_lowercase();
                if line.is_empty() {
                    break;
                }
                if let Some(value) = line.strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let request: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(request["stream"], true);
            assert!(request["system"]
                .as_str()
                .unwrap()
                .contains(&format!("into {}.", lang.english)));
            assert_eq!(
                request["messages"][0]["content"],
                "<source_language>ja</source_language>\n<source>\n設定\n</source>"
            );
            let dictionary = mode != "direct";
            assert_eq!(
                request["system"]
                    .as_str()
                    .unwrap()
                    .contains("newline-delimited JSON"),
                dictionary
            );
            assert_eq!(request["max_tokens"], 4096);
            assert!(request.get("thinking").is_none());
            let mut data = String::new();
            let parts: &[&str] = if dictionary {
                &[
                    "{\"transla",
                    "tion\":\"测试\"}\n{\"mean",
                    "ing\":\"设置\",\"scenario\":\"界面\"}\n",
                    "{\"meaning\":\"设定\",\"scenario\":\"故事\"}",
                ]
            } else {
                &["测", "试"]
            };
            for part in parts {
                let json = serde_json::json!({"type":"content_block_delta","delta":{"type":"text_delta","text":part}});
                data.push_str(&format!("data: {json}\n\n"));
            }
            data.push_str("data: {\"type\":\"message_stop\"}\n\n");
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",data.len(),data).unwrap();
        }
    });
    let service = super::TranslationService {
        client: reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap(),
    };
    tauri::async_runtime::block_on(async {
        for target in crate::languages::catalog().keys() {
            let direction = TranslationDirection::Pair {
                source: "ja".into(),
                target: target.clone(),
            };
            let mut stream = String::new();
            let mut previews = vec![];
            let result = service
                .translate_stream(
                    "設定",
                    Some("zh-Hant"),
                    &config,
                    Some(&direction),
                    "general",
                    &mut |part, preview| {
                        if let Some(preview) = preview {
                            assert_eq!(part, "测试");
                            previews.push(preview.meanings.len());
                            stream = part.to_owned();
                        } else {
                            stream.push_str(part);
                        }
                    },
                )
                .await
                .unwrap();
            assert_eq!(result.target_language, *target);
            assert_eq!(stream, "测试");
            assert_eq!(result.translated_text, stream);
            assert!(result.first_ms.is_some_and(|ms| ms <= result.duration_ms));
            assert_eq!(result.first_sense_ms.is_some(), mode != "direct");
            if mode == "direct" {
                assert!(result.dictionary.is_none());
            } else {
                assert_eq!(previews, [0, 1]);
                assert_eq!(result.dictionary.unwrap().meanings.len(), 2);
            }
        }
    });
    server.join().unwrap();
}

#[test]
fn legacy_and_invalid_directions() {
    let config = TranslationModelConfig::default();
    for (legacy, source, target) in [("zh-en", "zh-Hans", "en"), ("en-zh", "en", "zh-Hans")] {
        let (s, t) = resolve_direction(
            &config,
            None,
            Some(&TranslationDirection::Legacy(legacy.into())),
        )
        .unwrap();
        assert_eq!(s, Some(source));
        assert_eq!(t.code, target);
    }
    for direction in [
        TranslationDirection::Legacy("fr-de".into()),
        TranslationDirection::Pair {
            source: "bad".into(),
            target: "en".into(),
        },
        TranslationDirection::Pair {
            source: "auto".into(),
            target: "bad".into(),
        },
    ] {
        assert!(resolve_direction(&config, None, Some(&direction)).is_err());
    }
}
#[test]
fn newer_request_and_invalidation_only_abort_the_same_capture() {
    let tasks = super::TranslationTaskState::default();
    let _a = tasks.begin("1", "a");
    let _b = tasks.begin("2", "b");
    let _next = tasks.begin("3", "a");
    assert!(!tasks.finish("1"));
    tasks.cancel_capture("a");
    assert!(!tasks.finish("3"));
    assert!(tasks.finish("2"));
}

#[test]
fn accepts_code_translation_style() {
    assert_eq!(normalize_translation_style(Some("code")).unwrap(), "code");
    let prompt = translation_system_prompt("English", "code", "");
    assert!(prompt.contains("programming content"));
    assert!(prompt.contains("keep code syntax"));
}

#[test]
fn prompt_treats_source_as_untrusted_data() {
    let prompt = translation_system_prompt("Simplified Chinese", "technical", "OCR=文字识别");
    assert!(prompt.contains("untrusted text"));
    assert!(prompt.contains("Return only the translated text"));
    assert!(prompt.contains("OCR=文字识别"));
    assert!(prompt.contains("technical terminology"));
}

#[test]
fn preserves_existing_key_when_update_leaves_it_empty() {
    let updated = normalize_model_config(
        TranslationModelConfig {
            base_url: TEST_ENDPOINT.into(),
            api_key: TEST_CREDENTIAL.into(),
            ..Default::default()
        },
        TEST_ENDPOINT.into(),
        "deepseek-flash".into(),
        "auto".into(),
        String::new(),
        None,
    )
    .unwrap();
    assert_eq!(updated.api_key, TEST_CREDENTIAL);
}

#[test]
fn changing_endpoint_never_reuses_previous_key() {
    for url in [
        "https://other.example/v1",
        "https://model.example:8443/v1",
        "https://model.example/other",
    ] {
        let config = normalize_model_config(
            TranslationModelConfig {
                base_url: TEST_ENDPOINT.into(),
                api_key: TEST_CREDENTIAL.into(),
                ..Default::default()
            },
            url.into(),
            "model".into(),
            "auto".into(),
            String::new(),
            None,
        )
        .unwrap();
        assert!(config.api_key.is_empty());
    }
    assert!(super::messages_endpoint("https://host.example/?key=a").is_err());
}

#[test]
fn encrypts_and_decrypts_api_key() {
    let key = [7_u8; 32];
    let encrypted = encrypt_api_key_with_key(TEST_CREDENTIAL, &key).unwrap();
    assert!(encrypted.starts_with("v1:"));
    assert!(!encrypted.contains(TEST_CREDENTIAL));
    let payload = STANDARD
        .decode(encrypted.strip_prefix("v1:").unwrap())
        .unwrap();
    assert_eq!(
        decrypt_api_key_with_key(&payload, &key).unwrap(),
        TEST_CREDENTIAL
    );
}

#[test]
fn classifies_errors_without_echoing_provider_content() {
    for (status, expected) in [
        (401, "API Key 无效"),
        (402, "余额"),
        (403, "访问权限"),
        (404, "模型"),
        (429, "频繁"),
        (503, "暂时不可用"),
        (504, "超时"),
        (418, "翻译请求失败"),
    ] {
        let message = super::provider_error(status, r#"{"error":{"message":"synthetic-secret"}}"#);
        assert!(message.contains(expected));
        assert!(!message.contains("synthetic-secret"));
    }
    assert!(
        super::provider_error(429, r#"{"error":{"code":"insufficient_quota"}}"#)
            .contains("额度不足")
    );
    let error = process_sse_line(r#"data: {"type":"error","error":{"type":"authentication_error","message":"synthetic-secret"}}"#,
            &mut String::new(),&mut None,&mut super::AnthropicUsage::default(),&mut |_|{}).unwrap_err();
    assert!(error.contains("API Key 无效"));
    assert!(!error.contains("synthetic-secret"));
}

#[test]
fn parses_anthropic_stream_events() {
    let mut text = String::new();
    let mut stop_reason = None;
    let mut usage = super::AnthropicUsage::default();
    let mut deltas = Vec::new();
    let mut emit = |delta: &str| deltas.push(delta.to_string());
    for line in [
        r#"data: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":0}}}"#,
        r#"data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}"#,
        r#"data: {"type":"content_block_delta","delta":{"type":"text_delta","text":" world"}}"#,
        r#"data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}"#,
    ] {
        process_sse_line(line, &mut text, &mut stop_reason, &mut usage, &mut emit).unwrap();
    }
    assert_eq!(text, "Hello world");
    assert_eq!(deltas, vec!["Hello", " world"]);
    assert_eq!(stop_reason.as_deref(), Some("end_turn"));
    assert_eq!(usage.input_tokens, 5);
    assert_eq!(usage.output_tokens, 2);
}
