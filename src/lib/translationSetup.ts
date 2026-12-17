import type { TranslationModelConfig } from "../types";

export function missingTranslationSetting(config: TranslationModelConfig) {
  if (!config.baseUrl.trim()) return "baseUrl";
  if (!config.model.trim()) return "model";
  if (!config.apiKeyConfigured) return "apiKey";
  return null;
}

export const setupHints = {
  baseUrl: "请在「设置 → 翻译」中填写服务地址。",
  model: "请在「设置 → 翻译」中填写模型名称。",
  apiKey: "请在「设置 → 翻译」中填写 API Key。",
};
