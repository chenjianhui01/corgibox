import { t, locale } from "./i18n";
import catalog from "./languages.json";
export type LanguageCode = keyof typeof catalog;
export type LanguageChoice = LanguageCode | "auto";
export const languages = (Object.keys(catalog) as LanguageCode[]).map(
  (code) => ({
    code,
    ...catalog[code],
    get label() {
      return locale() === "en" ? catalog[code].english : catalog[code].label;
    },
  }),
);

export function languageCode(raw?: string | null): LanguageCode | undefined {
  if (!raw) return;
  const code = raw.toLowerCase().replaceAll("_", "-");
  if (code.startsWith("zh"))
    return /hant|-(tw|hk|mo)/.test(code) ? "zh-Hant" : "zh-Hans";
  return languages.find((l) => l.code === code.split("-")[0])?.code;
}

export function languageLabel(code?: string | null) {
  const key = languageCode(code);
  return key
    ? locale() === "en"
      ? catalog[key].english
      : catalog[key].label
    : code || t("未确定");
}

export type LanguagePreferences = {
  targetLanguage: LanguageChoice;
  chineseTarget: LanguageCode;
  foreignTarget: LanguageCode;
};

export const defaultLanguages: LanguagePreferences = {
  targetLanguage: "auto",
  chineseTarget: "en",
  foreignTarget: "zh-Hans",
};

export function preferredTarget(
  source: LanguageCode | undefined,
  prefs: LanguagePreferences,
) {
  return prefs.targetLanguage !== "auto"
    ? prefs.targetLanguage
    : source?.startsWith("zh")
      ? prefs.chineseTarget
      : prefs.foreignTarget;
}
