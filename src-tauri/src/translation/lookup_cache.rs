use super::{dictionary::Dictionary, TranslationModelConfig, TranslationResult};
use std::sync::{Arc, Mutex, Weak};
const BYTE_LIMIT: usize = 1024 * 1024;
pub type Observer = dyn Fn(&str, Option<&Dictionary>) + Send + Sync;
#[derive(Clone, Default)]
pub struct Subscribers(Arc<Mutex<Vec<Weak<Observer>>>>);
impl Subscribers {
    fn add(&self, callback: &Arc<Observer>) {
        let mut list = self.0.lock().unwrap();
        list.retain(|v| v.strong_count() > 0);
        list.push(Arc::downgrade(callback));
    }
    pub fn emit(&self, text: &str, entry: Option<&Dictionary>) {
        let active: Vec<_> = self
            .0
            .lock()
            .unwrap()
            .iter()
            .filter_map(Weak::upgrade)
            .collect();
        for listener in active {
            listener(text, entry);
        }
    }
}
use futures_util::{
    future::{BoxFuture, Shared, WeakShared},
    FutureExt,
};
use std::{
    collections::{HashMap, VecDeque},
    time::{Duration, Instant},
};

const LIMIT: usize = 100;
const TTL: Duration = Duration::from_secs(30 * 60);
type Job = BoxFuture<'static, Result<TranslationResult, String>>;
type Key = blake3::Hash;

// Store no source lookup strings or credentials in the index.
pub fn key(
    text: &str,
    source: Option<&str>,
    target: &str,
    style: &str,
    config: &TranslationModelConfig,
) -> Key {
    let mut hasher = blake3::Hasher::new();
    for value in [
        text.trim(),
        source.unwrap_or("auto"),
        target,
        style,
        &config.translation_mode,
        &config.dictionary_detail,
        &config.explanation_language,
        &config.model,
        &config.base_url,
        &config.glossary,
        &config.updated_at,
        &config.api_key,
    ] {
        hasher.update(&(value.len() as u64).to_le_bytes());
        hasher.update(value.as_bytes());
    }
    hasher.finalize()
}

#[derive(Default)]
pub struct Cache {
    entries: VecDeque<(Key, Instant, TranslationResult, usize)>,
    // Weak references never keep an HTTP request or a cancelled window alive.
    running: HashMap<Key, (WeakShared<Job>, Subscribers)>,
}
impl Cache {
    pub fn start(
        &mut self,
        key: Key,
        refresh: bool,
        observer: &Arc<Observer>,
        job: impl FnOnce(Subscribers) -> Job,
    ) -> (Shared<Job>, Subscribers) {
        self.entries.retain(|(_, at, ..)| at.elapsed() < TTL);
        self.running.retain(|_, (weak, _)| weak.upgrade().is_some());
        if let Some((weak, listeners)) = self.running.get(&key) {
            if let Some(same) = weak.upgrade() {
                listeners.add(observer);
                return (same, listeners.clone());
            }
        }
        let listeners = Subscribers::default();
        if !refresh {
            if let Some(i) = self.entries.iter().position(|item| item.0 == key) {
                let item = self.entries.remove(i).unwrap();
                let mut hit = item.2.clone();
                hit.cached = true;
                hit.duration_ms = 0;
                hit.first_ms = None;
                hit.first_sense_ms = None;
                hit.input_tokens = None;
                hit.output_tokens = None;
                self.entries.push_front(item);
                return (
                    futures_util::future::ready(Ok(hit)).boxed().shared(),
                    listeners,
                );
            }
        }
        listeners.add(observer);
        let shared = job(listeners.clone()).shared();
        if let Some(weak) = shared.downgrade() {
            self.running.insert(key, (weak, listeners.clone()));
        }
        (shared, listeners)
    }
    pub fn complete(&mut self, key: Key, listeners: Subscribers, result: &TranslationResult) {
        // Ignore stale completions after clearing, settings changes or newer jobs.
        if self
            .running
            .get(&key)
            .is_some_and(|(_, current)| Arc::ptr_eq(&current.0, &listeners.0))
        {
            self.running.remove(&key);
            self.remember(key, result);
        }
    }
    fn remember(&mut self, key: Key, result: &TranslationResult) {
        let Some(entry) = &result.dictionary else {
            return;
        };
        if result.truncated || result.cached || result.malformed {
            return;
        }
        let size = std::mem::size_of::<TranslationResult>()
            + std::mem::size_of_val(entry.meanings.as_slice())
            + std::mem::size_of_val(entry.collocations.as_slice())
            + serde_json::to_vec(entry).map_or(BYTE_LIMIT, |bytes| bytes.len())
            + result.translated_text.len()
            + result.target_language.len()
            + result.provider.len()
            + result.model.len();
        if size > BYTE_LIMIT {
            return;
        }
        self.entries.retain(|item| item.0 != key);
        self.entries
            .push_front((key, Instant::now(), result.clone(), size));
        let mut total = self.entries.iter().map(|e| e.3).sum::<usize>();
        while self.entries.len() > LIMIT || total > BYTE_LIMIT {
            if let Some(last) = self.entries.pop_back() {
                total -= last.3;
            } else {
                break;
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cache_respects_config_and_lru_and_shares_only_active_jobs() {
        let mut config = TranslationModelConfig::default();
        let k = key("port", Some("en"), "zh-Hans", "general", &config);
        config.glossary = "port=端口".into();
        assert_ne!(k, key("port", Some("en"), "zh-Hans", "general", &config));
        let mut c = Cache::default();
        let job = |_| futures_util::future::pending().boxed();
        let observer: Arc<Observer> = Arc::new(|_, _| {});
        let messages = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = messages.clone();
        let subscriber: Arc<Observer> = Arc::new(move |_, _| {
            count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        });
        let (a, list) = c.start(k, false, &observer, job);
        let (b, _) = c.start(k, false, &subscriber, job);
        list.emit("one", None);
        drop(subscriber);
        list.emit("two", None);
        assert_eq!(messages.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(a.ptr_eq(&b));
        drop((a, b));
        assert!(c.running[&k].0.upgrade().is_none());
        let mut result = TranslationResult {
            truncated: true,
            cached: false,
            first_ms: Some(1),
            first_sense_ms: Some(2),
            malformed: false,
            translated_text: "端口".into(),
            dictionary: Some(Default::default()),
            target_language: "zh-Hans".into(),
            model: "test".into(),
            provider: "test".into(),
            duration_ms: 128,
            input_tokens: Some(8),
            output_tokens: Some(7),
        };
        c.remember(k, &result);
        assert!(c.entries.is_empty());
        result.truncated = false;
        for n in 0..LIMIT {
            c.remember(blake3::hash(&n.to_le_bytes()), &result);
        }
        let oldest = blake3::hash(&0usize.to_le_bytes());
        let hit = tauri::async_runtime::block_on(c.start(oldest, false, &observer, job).0).unwrap();
        assert_eq!(hit.output_tokens, None);
        c.remember(k, &result);
        assert_eq!(c.entries.len(), LIMIT);
        assert_eq!(c.entries[1].0, oldest);
        c.entries[0].1 -= TTL;
        drop(c.start(k, false, &observer, job));
        assert!(!c.entries.iter().any(|e| e.0 == k));
        drop(c.start(oldest, true, &observer, job));
        assert!(c.entries.iter().any(|e| e.0 == oldest));
        let (_, refresh) = c.start(oldest, true, &observer, job);
        result.translated_text = "港口".into();
        c.complete(oldest, refresh, &result);
        assert_eq!(c.entries.front().unwrap().2.translated_text, "港口");
        let start = Instant::now();
        for _ in 0..10000 {
            let cached =
                tauri::async_runtime::block_on(c.start(oldest, false, &observer, job).0).unwrap();
            assert!(cached.cached && cached.first_ms.is_none());
        }
        eprintln!("10000 local dictionary cache hits: {:?}", start.elapsed());
        result.translated_text = "x".repeat(BYTE_LIMIT / 2);
        c.remember(k, &result);
        c.remember(oldest, &result);
        assert_eq!(c.entries.len(), 1);
        let (_, pending) = c.start(k, true, &observer, job);
        c = Cache::default();
        c.complete(k, pending, &result);
        assert!(c.entries.is_empty());
    }
}
