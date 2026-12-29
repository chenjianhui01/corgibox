use super::*;
// Other Anthropic-compatible providers may reject the optional thinking field.
pub(super) fn lookup_thinking(endpoint: &str, lookup: bool) -> Option<serde_json::Value> {
    (lookup && endpoint == "https://api.deepseek.com/anthropic/v1/messages")
        .then(|| serde_json::json!({"type":"disabled"}))
}

#[derive(Serialize)]
pub(super) struct AnthropicRequest<'a> {
    pub(super) model: &'a str,
    pub(super) max_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) thinking: Option<serde_json::Value>,
    pub(super) system: String,
    pub(super) messages: Vec<AnthropicMessage<'a>>,
    pub(super) stream: bool,
}

#[derive(Serialize)]
pub(super) struct AnthropicMessage<'a> {
    pub(super) role: &'a str,
    pub(super) content: String,
}

#[derive(Default, Deserialize)]
pub(super) struct StreamPayload {
    #[serde(rename = "type")]
    kind: String,
    delta: Option<StreamDelta>,
    usage: Option<AnthropicUsage>,
    message: Option<StreamMessage>,
    pub(super) error: Option<ProviderError>,
}

#[derive(Deserialize)]
pub(super) struct StreamDelta {
    #[serde(rename = "type")]
    pub(super) kind: Option<String>,
    text: Option<String>,
    stop_reason: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct StreamMessage {
    usage: Option<AnthropicUsage>,
}

#[derive(Default, Deserialize)]
pub(super) struct AnthropicUsage {
    #[serde(default)]
    pub(super) input_tokens: u64,
    #[serde(default)]
    pub(super) output_tokens: u64,
}

#[derive(Deserialize)]
pub(super) struct ProviderErrorEnvelope {
    pub(super) error: Option<ProviderError>,
}

#[derive(Deserialize)]
pub(super) struct ProviderError {
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    code: serde_json::Value,
    #[serde(default)]
    message: String,
}

pub(super) fn validate_end(reason: Option<&str>) -> Result<(), String> {
    match reason {
        Some("end_turn" | "stop_sequence" | "complete") => Ok(()),
        Some("max_tokens") => Err("译文超过模型输出上限，请缩短截图区域后重试".into()),
        _ => Err("翻译中断，收到的译文可能不完整，请重试".into()),
    }
}

#[test]
fn rejects_truncated_streams() {
    for r in [None, Some("refusal"), Some("max_tokens")] {
        assert!(validate_end(r).is_err());
    }
    assert!(validate_end(Some("end_turn")).is_ok());
}

pub(super) fn process_sse_line<F>(
    line: &str,
    translated_text: &mut String,
    stop_reason: &mut Option<String>,
    usage: &mut AnthropicUsage,
    on_delta: &mut F,
) -> Result<(), String>
where
    F: FnMut(&str),
{
    let Some(data) = line.trim().strip_prefix("data:") else {
        return Ok(());
    };
    let data = data.trim();
    if data == "[DONE]" {
        stop_reason.get_or_insert_with(|| "complete".into());
        return Ok(());
    }
    if data.is_empty() {
        return Ok(());
    }
    let event: StreamPayload = serde_json::from_str(data)
        .map_err(|_| "翻译响应格式无效，请检查服务接口是否兼容".to_string())?;
    match event.kind.as_str() {
        "message_stop" => {
            stop_reason.get_or_insert_with(|| "complete".into());
        }
        "message_start" => {
            if let Some(event_usage) = event.message.and_then(|message| message.usage) {
                usage.input_tokens = event_usage.input_tokens;
                usage.output_tokens = event_usage.output_tokens;
            }
        }
        "content_block_delta" => {
            if let Some(delta) = event.delta {
                if delta.kind.as_deref() == Some("text_delta") {
                    if let Some(text) = delta.text.filter(|text| !text.is_empty()) {
                        translated_text.push_str(&text);
                        on_delta(&text);
                    }
                }
            }
        }
        "message_delta" => {
            if let Some(delta) = event.delta {
                if let Some(reason) = delta.stop_reason {
                    *stop_reason = Some(reason);
                }
            }
            if let Some(event_usage) = event.usage {
                if event_usage.input_tokens > 0 {
                    usage.input_tokens = event_usage.input_tokens;
                }
                if event_usage.output_tokens > 0 {
                    usage.output_tokens = event_usage.output_tokens;
                }
            }
        }
        "error" => {
            return Err(service_error(None, event.error.as_ref()));
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn provider_error(status: u16, body: &str) -> String {
    let error = serde_json::from_str::<ProviderErrorEnvelope>(body)
        .ok()
        .and_then(|v| v.error);
    service_error(Some(status), error.as_ref())
}

// 服务端可能回显请求内容或凭证。只根据错误类型、状态码和已知提示分类。
fn service_error(status: Option<u16>, error: Option<&ProviderError>) -> String {
    let hint = error
        .map(|e| {
            format!(
                "{} {} {}",
                e.kind,
                e.code.as_str().unwrap_or_default(),
                e.message
            )
            .to_lowercase()
        })
        .unwrap_or_default();
    let has = |terms: &[&str]| terms.iter().any(|term| hint.contains(term));
    let message = if status == Some(402)
        || has(&[
            "insufficient_balance",
            "insufficient balance",
            "insufficient_quota",
            "credit balance",
            "余额不足",
            "额度不足",
            "额度已用完",
        ]) {
        "翻译服务余额或用量额度不足，请检查服务商账户"
    } else if status == Some(401)
        || has(&[
            "authentication_error",
            "invalid_api_key",
            "invalid api key",
            "invalid x-api-key",
            "api key 无效",
        ])
    {
        "API Key 无效或已过期，请在翻译设置中更新"
    } else if status == Some(403) || has(&["permission_error"]) {
        "没有访问权限，请检查 API Key 的模型授权"
    } else if status == Some(429) || has(&["rate_limit_error", "rate limit"]) {
        "翻译请求过于频繁，请稍后重试"
    } else if matches!(status, Some(408 | 504)) {
        "翻译服务响应超时，请稍后重试"
    } else if status == Some(404) || has(&["model_not_found", "model not found", "模型不存在"])
    {
        "找不到翻译服务或模型，请检查服务地址和模型名称"
    } else if status.is_some_and(|s| s >= 500) || has(&["overloaded_error"]) {
        "翻译服务暂时不可用，请稍后重试"
    } else if status == Some(400) {
        "翻译服务拒绝了请求，请检查模型和接口格式"
    } else {
        "翻译请求失败，请检查服务配置后重试"
    };
    match status {
        Some(code) => format!("{message}（HTTP {code}）"),
        None => message.into(),
    }
}
