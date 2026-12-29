import { Copy, Volume2, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { languageCode, type LanguageCode } from "../lib/languages";
import type { DictionaryEntry, DictionaryPart } from "../types";

function Highlight({ text, word }: { text: string; word: string }) {
  const term = word
    .trim()
    .replace(/^[“"‘]+|[”"’!?.,。！]+$/gu, "")
    .replace(/\s+/g, " ");
  if (!term) return <>{text}</>;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern =
    (/^[a-z0-9]/i.test(term) ? "\\b" : "") +
    escaped +
    (/[a-z0-9]$/i.test(term) ? "\\b" : "");
  return (
    <>
      {text
        .split(new RegExp("(" + pattern + ")", "igu"))
        .map((v, i) => (i % 2 ? <mark key={i}>{v}</mark> : v))}
    </>
  );
}

function useVoice(language?: LanguageCode) {
  const active = useRef<SpeechSynthesisUtterance | null>(null);
  const [playing, setPlaying] = useState("");
  const [failed, setFailed] = useState(false);
  const [accent, setAccent] = useState(() =>
    localStorage.getItem("dictionary-accent") === "en-GB" ? "en-GB" : "en-US",
  );
  const [slow, setSlow] = useState(false);
  const engine = window.speechSynthesis;
  const voices = useRef<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const update = () => {
      voices.current = engine?.getVoices().filter((v) => v.localService) ?? [];
      if (voices.current.length) setFailed(false);
    };
    update();
    engine?.addEventListener?.("voiceschanged", update);
    return () => {
      engine?.removeEventListener?.("voiceschanged", update);
      if (active.current) {
        active.current = null;
        engine.cancel();
      }
    };
  }, [engine]);
  function toggle(text: string, id: string) {
    if (active.current) {
      active.current = null;
      engine.cancel();
      setPlaying("");
      if (playing === id) return;
    }
    const code = language ?? (/^[a-zA-Z '-]+$/.test(text) ? "en" : undefined);
    const candidates = voices.current.filter(
      (v) => code && languageCode(v.lang) === code,
    );
    const voice =
      (code === "en"
        ? candidates.find((v) => v.lang.replace("_", "-") === accent)
        : undefined) ??
      candidates.find((v) => v.default) ??
      candidates[0];
    if (!voice || !window.SpeechSynthesisUtterance) {
      setFailed(true);
      return;
    }
    const speech = new SpeechSynthesisUtterance(text);
    speech.voice = voice;
    speech.lang = voice.lang;
    speech.rate = slow ? 0.75 : 1;
    active.current = speech;
    const finish = (error: boolean) => {
      if (active.current === speech) {
        active.current = null;
        setPlaying("");
        setFailed(error);
      }
    };
    speech.onend = () => finish(false);
    speech.onerror = () => finish(true);
    setFailed(false);
    setPlaying(id);
    try {
      engine.speak(speech);
    } catch {
      finish(true);
    }
  }
  function button(text: string, id: string) {
    const current = playing === id;
    const label = current
      ? t("停止朗读")
      : id === "term"
        ? t("朗读原词")
        : t("朗读例句 {0}", id);
    return (
      <button title={label} aria-label={label} onClick={() => toggle(text, id)}>
        {current ? <Square size={14} /> : <Volume2 size={15} />}
      </button>
    );
  }
  const controls = (
    <>
      {language === "en" && (
        <select
          className="accent-choice"
          title={t("首选口音")}
          aria-label={t("首选口音")}
          value={accent}
          onChange={(e) => {
            setAccent(e.target.value);
            localStorage.setItem("dictionary-accent", e.target.value);
          }}
        >
          <option value="en-US">{t("美式")}</option>
          <option value="en-GB">{t("英式")}</option>
        </select>
      )}
      <button
        aria-pressed={slow}
        title={t("切换朗读速度")}
        onClick={() => setSlow(!slow)}
      >
        {slow ? "0.75×" : "1×"}
      </button>
      {failed && (
        <small role="status">
          {t("没有可用的本地语音，请检查原文语言和系统语音设置。")}
        </small>
      )}
    </>
  );
  return { controls, button };
}

const emptyEntry: DictionaryEntry = {
  lemma: "",
  phonetic: "",
  meanings: [],
  collocations: [],
  tip: "",
};

export function DictionaryResult({
  word,
  language,
  entry = emptyEntry,
  onRequestDetails,
  primary,
  onCopy,
  selected,
  onSelect,
}: {
  word: string;
  language?: LanguageCode;
  entry?: DictionaryEntry;
  onRequestDetails?: () => void;
  primary: string;
  onCopy?: (part: DictionaryPart) => void;
  selected?: number;
  onSelect?: (index: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLElement>(null);
  const voice = useVoice(language);
  useEffect(() => {
    if (selected === undefined) return;
    if (selected >= 3 && !expanded) {
      setExpanded(true);
      return;
    }
    root.current
      ?.querySelector('[data-sense="' + selected + '"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [selected, expanded]);
  const copy = (part: DictionaryPart, label: string) =>
    onCopy && (
      <button aria-label={label} title={label} onClick={() => onCopy(part)}>
        <Copy size={14} />
      </button>
    );
  const sense = (m: DictionaryEntry["meanings"][number], i: number) => (
    <li key={i} data-sense={i} className={selected === i ? "chosen" : ""}>
      <div className="lookup-row">
        <button
          className="sense-choice"
          disabled={!onCopy}
          aria-pressed={selected === i}
          onClick={() => onSelect?.(i)}
          onDoubleClick={() => {
            onSelect?.(i);
            onCopy?.({ meaning: i });
          }}
        >
          <strong>{m.meaning}</strong>
          {m.partOfSpeech && <small>{m.partOfSpeech}</small>}
          <span className="lookup-context">{m.scenario}</span>
        </button>
        {copy({ meaning: i }, t("复制释义 {0}", i + 1))}
      </div>
      {m.example && (
        <details className="example" open={i === 0}>
          <summary>{t("双语例句")}</summary>
          <div className="lookup-pair">
            <div className="lookup-row">
              <span>
                <Highlight word={word} text={m.example} />
              </span>
              {voice.button(m.example, String(i + 1))}
              {copy({ example: i }, t("复制例句 {0}", i + 1))}
            </div>
            <div className="lookup-row">
              <span>{m.exampleTranslation}</span>
              {copy({ exampleTranslation: i }, t("复制例句译文 {0}", i + 1))}
              {onCopy && (
                <button onClick={() => onCopy({ examplePair: i })}>
                  {t("复制双语")}
                </button>
              )}
            </div>
          </div>
        </details>
      )}
    </li>
  );
  return (
    <section
      className="lookup"
      aria-label={t("词典释义")}
      tabIndex={0}
      ref={root}
    >
      <div className="lookup-row">
        <strong className="lookup-term">{word}</strong>
        {voice.button(word, "term")}
        {voice.controls}
        {onCopy && (
          <button className="lookup-all" onClick={() => onCopy("all")}>
            <Copy size={13} />
            {t("复制全部")}
          </button>
        )}
      </div>
      {((entry.lemma && entry.lemma !== word) || entry.phonetic) && (
        <small>
          {entry.lemma && entry.lemma !== word && (
            <span>
              {t("原形")} · {entry.lemma}{" "}
            </span>
          )}
          {entry.phonetic}
        </small>
      )}
      {primary.trim().toLowerCase() !==
        entry.meanings[0]?.meaning.trim().toLowerCase() && (
        <div className="lookup-primary">{primary}</div>
      )}
      {onRequestDetails && (
        <button
          className="lookup-request"
          type="button"
          onClick={onRequestDetails}
        >
          {t("请求详细释义")}
        </button>
      )}
      {entry.meanings.length > 0 && (
        <ol>{entry.meanings.slice(0, 3).map(sense)}</ol>
      )}
      {entry.meanings.length > 3 && (
        <details
          open={expanded}
          onToggle={(e) => {
            setExpanded(e.currentTarget.open);
            if (!e.currentTarget.open && (selected ?? 0) >= 3) onSelect?.(2);
          }}
        >
          <summary>
            {t("更多释义")} · {entry.meanings.length - 3}
          </summary>
          <ol start={4}>
            {entry.meanings.slice(3).map((m, i) => sense(m, i + 3))}
          </ol>
        </details>
      )}
      {entry.collocations.length > 0 && (
        <details>
          <summary>{t("常用搭配")}</summary>
          {entry.collocations.map((p, i) => (
            <div key={i} className="lookup-row">
              <strong>{p.phrase}</strong>
              {copy({ collocation: i }, t("复制搭配 {0}", i + 1))}
              <span>{p.translation}</span>
              {copy(
                { collocationTranslation: i },
                t("复制搭配译文 {0}", i + 1),
              )}
              {onCopy && (
                <button onClick={() => onCopy({ collocationPair: i })}>
                  {t("复制双语")}
                </button>
              )}
            </div>
          ))}
        </details>
      )}
      {entry.tip && <p className="lookup-tip">{entry.tip}</p>}
    </section>
  );
}
