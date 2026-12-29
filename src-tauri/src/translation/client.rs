use super::*;
impl TranslationService {
    pub(super) async fn translate(
        &self,
        text: &str,
        source_language: Option<&str>,
        config: &TranslationModelConfig,
        direction: Option<&TranslationDirection>,
        translation_style: &str,
    ) -> Result<TranslationResult, String> {
        // Quick panel and connection test are plain-text consumers.
        let mut config = config.clone();
        config.translation_mode = "direct".into();
        self.translate_stream(
            text,
            source_language,
            &config,
            direction,
            translation_style,
            &mut |_, _| {},
        )
        .await
    }

    pub(super) async fn translate_stream<F>(
        &self,
        text: &str,
        source_language: Option<&str>,
        config: &TranslationModelConfig,
        direction: Option<&TranslationDirection>,
        translation_style: &str,
        on_delta: &mut F,
    ) -> Result<TranslationResult, String>
    where
        F: FnMut(&str, Option<&dictionary::Dictionary>),
    {
        let text = text.trim();
        if text.is_empty() {
            return Err("OCR 没有识别到可翻译的文字".to_string());
        }
        if config.model.trim().is_empty() {
            return Err("请先在设置中填写翻译模型".to_string());
        }
        if config.api_key.trim().is_empty() {
            return Err("尚未配置翻译 API Key，请先在设置中填写".to_string());
        }
        let api_key = decrypt_api_key(&config.api_key)?;

        let endpoint = messages_endpoint(&config.base_url)?;
        let (source_language, target) = resolve_direction(config, source_language, direction)?;
        let term = classifier::term(text, &config.translation_mode, translation_style);
        let lookup = term.is_some();
        let mut system_prompt = if lookup {
            dictionary::prompt(
                target.display_name,
                translation_style,
                config,
                source_language,
            )
        } else {
            translation_system_prompt(target.display_name, translation_style, &config.glossary)
        };
        let text = term.as_deref().unwrap_or(text);
        if lookup && classifier::identifier_parts(text).is_some() {
            system_prompt.push_str(
                " Split identifier into words and explain their combined technical meaning.",
            );
        }
        let user_prompt = format!(
            "<source_language>{}</source_language>\n<source>\n{text}\n</source>",
            source_language.unwrap_or("auto")
        );
        let body = AnthropicRequest {
            model: config.model.trim(),
            // Limit the number of senses in the prompt and decoder. Leave headroom
            // for reasoning tokens and the JSON envelope on compatible endpoints.
            max_tokens: MAX_TRANSLATION_TOKENS,
            thinking: lookup_thinking(&endpoint, lookup),
            system: system_prompt,
            messages: vec![AnthropicMessage {
                role: "user",
                content: user_prompt,
            }],
            stream: true,
        };

        let started = Instant::now();
        let response = self
            .client
            .post(endpoint)
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.map_err(network_error)?;
            return Err(provider_error(status.as_u16(), &body).replace(&api_key, "[已隐藏]"));
        }

        let mut parser = dictionary::Decoder {
            detail: config.dictionary_detail.clone(),
            ..Default::default()
        };
        let mut fragment = String::new();
        let mut first_ms = None;
        let mut first_sense_ms = None;
        let mut forward = |delta: &str| {
            if !lookup {
                if !delta.is_empty() && first_ms.is_none() {
                    first_ms = Some(started.elapsed().as_millis() as u64);
                }
                on_delta(delta, None);
                return;
            }
            for part in delta.split_inclusive('\n') {
                fragment.push_str(part);
                if part.ends_with('\n') {
                    let before = (parser.primary.is_empty(), parser.entry.meanings.len());
                    parser.line(&fragment);
                    fragment.clear();
                    if !parser.primary.is_empty() && before != (false, parser.entry.meanings.len())
                    {
                        let elapsed = started.elapsed().as_millis() as u64;
                        first_ms.get_or_insert(elapsed);
                        if !parser.entry.meanings.is_empty() {
                            first_sense_ms.get_or_insert(elapsed);
                        }
                        on_delta(&parser.primary, Some(&parser.entry));
                    }
                }
            }
        };
        let mut stream = response.bytes_stream();
        let mut pending = Vec::<u8>::new();
        let mut translated_text = String::new();
        let mut stop_reason = None;
        let mut usage = AnthropicUsage {
            input_tokens: 0,
            output_tokens: 0,
        };
        let read: Result<(), String> = async {
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(network_error)?;
                pending.extend_from_slice(&chunk);
                if lookup && (pending.len() > 512 * 1024 || translated_text.len() > 64 * 1024) {
                    return Err("未能解析词典结果，请尝试直接翻译".into());
                }
                let mut offset = 0;
                while let Some(pos) = pending[offset..].iter().position(|byte| *byte == b'\n') {
                    let line_end = offset + pos;
                    let line = &pending[offset..=line_end];
                    process_sse_line(
                        String::from_utf8_lossy(line)
                            .trim_end_matches(|character| character == '\r' || character == '\n'),
                        &mut translated_text,
                        &mut stop_reason,
                        &mut usage,
                        &mut forward,
                    )
                    .map_err(|e| e.replace(&api_key, "[已隐藏]"))?;
                    offset = line_end + 1;
                }
                pending.drain(..offset);
            }
            if !pending.is_empty() {
                process_sse_line(
                    &String::from_utf8_lossy(&pending),
                    &mut translated_text,
                    &mut stop_reason,
                    &mut usage,
                    &mut forward,
                )
                .map_err(|e| e.replace(&api_key, "[已隐藏]"))?;
            }
            if lookup && translated_text.len() > 64 * 1024 {
                return Err("未能解析词典结果，请尝试直接翻译".into());
            }
            Ok(())
        }
        .await;
        let text = translated_text.trim();
        let mut truncated = false;
        let mut malformed = false;
        let (translated_text, dictionary) = if lookup {
            parser.line(&fragment);
            if parser.malformed && read.is_ok() && validate_end(stop_reason.as_deref()).is_ok() {
                parser.recover(text);
            }
            malformed = parser.malformed;
            let valid = !parser.primary.is_empty() || !parser.entry.meanings.is_empty();
            if !valid && stop_reason.as_deref() != Some("max_tokens") {
                read?;
                validate_end(stop_reason.as_deref())?;
            } else if read.is_err()
                || stop_reason.is_none()
                || stop_reason.as_deref() == Some("max_tokens")
            {
                truncated = true;
            } else {
                validate_end(stop_reason.as_deref())?;
                truncated = parser.malformed;
            }
            if truncated {
                parser.finish_truncated()?
            } else {
                parser.finish(text)?
            }
        } else {
            read?;
            validate_end(stop_reason.as_deref())?;
            if text.is_empty() {
                return Err("模型没有返回译文".to_string());
            }
            (text.to_owned(), None)
        };
        let duration_ms = started.elapsed().as_millis() as u64;
        first_ms.get_or_insert(duration_ms);
        if dictionary.is_some() {
            first_sense_ms.get_or_insert(duration_ms);
        }
        Ok(TranslationResult {
            cached: false,
            malformed,
            first_ms,
            first_sense_ms,
            truncated,
            dictionary,
            translated_text,
            target_language: target.code.to_string(),
            provider: "DeepSeek Anthropic".to_string(),
            model: config.model.trim().to_string(),
            duration_ms,
            input_tokens: (usage.input_tokens > 0).then_some(usage.input_tokens),
            output_tokens: (usage.output_tokens > 0).then_some(usage.output_tokens),
        })
    }
}
