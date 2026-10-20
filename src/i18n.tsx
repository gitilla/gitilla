import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import it from "./locales/it.json";
import en from "./locales/en.json";

export type Language = "it" | "en";
type Parameters = Record<string, string | number>;
export const catalogs: Record<Language, Record<string, string>> = { it, en };
export function resolveLanguage(saved: string | null, browser = "it"): Language {
  if (saved === "it" || saved === "en") return saved;
  return browser.toLowerCase().split(/[-_]/)[0] === "en" ? "en" : "it";
}
export function translate(language: Language, key: string, parameters: Parameters = {}): string {
  const candidate = catalogs[language][key];
  const text = typeof candidate === "string" ? candidate : key;
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => String(parameters[name] ?? placeholder));
}
const aliases = new Map<string, string>();
const messagePatterns: { key: string; names: string[]; pattern: RegExp }[] = [];
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
for (const key of Object.keys(it)) {
  for (const text of new Set([key, catalogs.it[key], catalogs.en[key]])) {
    aliases.set(text, key);
    const names = [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    if (names.length) messagePatterns.push({ key, names, pattern: new RegExp(`^${text.split(/\{\w+\}/).map(escapePattern).join("(.*?)")}$`, "s") });
  }
}
messagePatterns.sort((a, b) => b.pattern.source.length - a.pattern.source.length);

// Translate application messages only; paths, Git diagnostics and repository content stay intact.
export function localizeMessage(language: Language, raw: string, depth = 0): string {
  if (!raw) return raw;
  const key = aliases.get(raw);
  if (key) return translate(language, key);
  if (depth >= 8) return raw;
  if (raw.startsWith("Error: ")) return `Error: ${localizeMessage(language, raw.slice(7), depth + 1)}`;
  for (const entry of messagePatterns) {
    const match = entry.pattern.exec(raw);
    if (!match) continue;
    const parameters = Object.fromEntries(entry.names.map((name, index) => [name, ["error", "detail"].includes(name) ? localizeMessage(language, match[index + 1], depth + 1) : match[index + 1]]));
    return translate(language, entry.key, parameters);
  }
  return raw;
}
const defaultValue = { language: "it" as Language, locale: "it-IT", setLanguage: (_language: Language) => {}, t: (key: string, parameters?: Parameters) => translate("it", key, parameters), message: (raw: string) => localizeMessage("it", raw) };
const I18nContext = createContext(defaultValue);

export function I18nProvider({ children, initialLanguage }: { children: ReactNode; initialLanguage?: Language }) {
  const [language, setLanguage] = useState<Language>(() => {
    if (initialLanguage) return initialLanguage;
    const browser = typeof navigator === "undefined" ? "it" : navigator.language;
    try { return resolveLanguage(localStorage.getItem("gitilla.language"), browser); }
    catch { return resolveLanguage(null, browser); }
  });
  useEffect(() => {
    document.documentElement.lang = language;
    try { localStorage.setItem("gitilla.language", language); }
    catch { /* Switching language still works when storage is unavailable. */ }
  }, [language]);
  const value = useMemo(() => ({ language, locale: language === "it" ? "it-IT" : "en-US", setLanguage, t: (key: string, parameters?: Parameters) => translate(language, key, parameters), message: (raw: string) => localizeMessage(language, raw) }), [language]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
export const useI18n = () => useContext(I18nContext);

export function LanguageSelector() {
  const { language, setLanguage, t } = useI18n();
  return <select className="language-selector" aria-label={t("language.label")} title={t("language.label")} value={language} onChange={(event) => setLanguage(resolveLanguage(event.target.value))}>
    <option value="it" lang="it">Italiano</option><option value="en" lang="en">English</option>
  </select>;
}
