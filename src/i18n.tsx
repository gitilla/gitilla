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
// A key with {count} holds the general ("other") form; `<key>_one` and the other CLDR categories
// override it when the language needs a different wording for that number.
const pluralRules: Record<Language, Intl.PluralRules> = {
  it: new Intl.PluralRules("it-IT"),
  en: new Intl.PluralRules("en-US"),
};
function pluralForm(
  language: Language,
  key: string,
  count: Parameters[string] | undefined,
): string | undefined {
  const value =
    typeof count === "number"
      ? count
      : typeof count === "string" && count.trim() !== ""
        ? Number(count)
        : NaN;
  if (!Number.isFinite(value)) return undefined;
  const candidate = catalogs[language][`${key}_${pluralRules[language].select(value)}`];
  return typeof candidate === "string" ? candidate : undefined;
}
export function translate(language: Language, key: string, parameters: Parameters = {}): string {
  const candidate = pluralForm(language, key, parameters.count) ?? catalogs[language][key];
  const text = typeof candidate === "string" ? candidate : key;
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    String(parameters[name] ?? placeholder),
  );
}
let aliases: Map<string, string> | null = null;
let messagePatterns: { key: string; names: string[]; pattern: RegExp }[] | null = null;
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function getAliases(): Map<string, string> {
  if (aliases) return aliases;
  aliases = new Map<string, string>();
  for (const key of Object.keys(it)) {
    // Plural variants are reached through their base key, which carries the count.
    if (/_(zero|one|two|few|many|other)$/.test(key)) continue;
    aliases.set(key, key);
    aliases.set(catalogs.it[key], key);
    aliases.set(catalogs.en[key], key);
  }
  return aliases;
}
function getMessagePatterns() {
  if (messagePatterns) return messagePatterns;
  messagePatterns = [];
  for (const key of Object.keys(it)) {
    if (/_(zero|one|two|few|many|other)$/.test(key)) continue;
    for (const text of new Set([key, catalogs.it[key], catalogs.en[key]])) {
      const names = [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
      if (names.length)
        messagePatterns.push({
          key,
          names,
          pattern: new RegExp(
            `^${text
              .split(/\{\w+\}/)
              .map(escapePattern)
              .join("(.*?)")}$`,
            "s",
          ),
        });
    }
  }
  messagePatterns.sort((a, b) => b.pattern.source.length - a.pattern.source.length);
  return messagePatterns;
}

// The backend codes its messages as an i18n key plus parameters between \u0001 and \u0002
// (see src-tauri/src/app_error.rs), so they can be found even inside other text.
export type CodedMessage = { key: string; params: Record<string, string> };
const codedMessages = /\u0001([^\u0001\u0002]*)\u0002/g;
function parseCoded(payload: string): CodedMessage | null {
  try {
    const value = JSON.parse(payload) as { key?: unknown; params?: unknown };
    if (typeof value.key !== "string") return null;
    const params =
      value.params && typeof value.params === "object"
        ? Object.fromEntries(
            Object.entries(value.params).map(([name, text]) => [name, String(text)]),
          )
        : {};
    return { key: value.key, params };
  } catch {
    return null;
  }
}
/** The coded message that makes up the whole of `raw`, if any. */
export function decodeMessage(raw: unknown): CodedMessage | null {
  const text = String(raw);
  const match = /^\u0001([^\u0001\u0002]*)\u0002$/.exec(text);
  return match ? parseCoded(match[1]) : null;
}

// Translate application messages only; paths, Git diagnostics and repository content stay intact.
export function localizeMessage(language: Language, raw: string, depth = 0): string {
  if (!raw) return raw;
  if (raw.includes("\u0001") && depth < 8) {
    return raw.replace(codedMessages, (whole, payload: string) => {
      const coded = parseCoded(payload);
      if (!coded) return whole;
      // Nested messages travel as parameters too; plain values such as paths are kept as they are.
      const params = Object.fromEntries(
        Object.entries(coded.params).map(([name, value]) => [
          name,
          ["error", "detail"].includes(name) ? localizeMessage(language, value, depth + 1) : value,
        ]),
      );
      return translate(language, coded.key, params);
    });
  }
  const key = getAliases().get(raw);
  if (key) return translate(language, key);
  if (depth >= 8) return raw;
  if (raw.startsWith("Error: "))
    return `Error: ${localizeMessage(language, raw.slice(7), depth + 1)}`;
  for (const entry of getMessagePatterns()) {
    const match = entry.pattern.exec(raw);
    if (!match) continue;
    const parameters = Object.fromEntries(
      entry.names.map((name, index) => [
        name,
        ["error", "detail"].includes(name)
          ? localizeMessage(language, match[index + 1], depth + 1)
          : match[index + 1],
      ]),
    );
    return translate(language, entry.key, parameters);
  }
  return raw;
}
const defaultValue = {
  language: "it" as Language,
  locale: "it-IT",
  setLanguage: (_language: Language) => {},
  t: (key: string, parameters?: Parameters) => translate("it", key, parameters),
  message: (raw: string) => localizeMessage("it", raw),
};
const I18nContext = createContext(defaultValue);

export function I18nProvider({
  children,
  initialLanguage,
}: {
  children: ReactNode;
  initialLanguage?: Language;
}) {
  const [language, setLanguage] = useState<Language>(() => {
    if (initialLanguage) return initialLanguage;
    const browser = typeof navigator === "undefined" ? "it" : navigator.language;
    try {
      return resolveLanguage(localStorage.getItem("gitilla.language"), browser);
    } catch {
      return resolveLanguage(null, browser);
    }
  });
  useEffect(() => {
    document.documentElement.lang = language;
    try {
      localStorage.setItem("gitilla.language", language);
    } catch {
      /* Switching language still works when storage is unavailable. */
    }
  }, [language]);
  const value = useMemo(
    () => ({
      language,
      locale: language === "it" ? "it-IT" : "en-US",
      setLanguage,
      t: (key: string, parameters?: Parameters) => translate(language, key, parameters),
      message: (raw: string) => localizeMessage(language, raw),
    }),
    [language],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
export const useI18n = () => useContext(I18nContext);

export function LanguageSelector() {
  const { language, setLanguage, t } = useI18n();
  return (
    <select
      className="language-selector"
      aria-label={t("language.label")}
      title={t("language.label")}
      value={language}
      onChange={(event) => setLanguage(resolveLanguage(event.target.value))}
    >
      <option value="it" lang="it">
        Italiano
      </option>
      <option value="en" lang="en">
        English
      </option>
    </select>
  );
}
