import i18n, { type InitOptions, type TOptions } from "i18next";
import { initReactI18next, useTranslation as useReactI18nextTranslation } from "react-i18next";

import { DEFAULT_LOCALE, i18nextResources, supportedLocales } from "./locales";

export type UiLocale = "en" | "vi";

export const UI_LOCALE_STORAGE_KEY = "humyla.locale";

export const UI_LOCALE_OPTIONS: ReadonlyArray<{ code: UiLocale; label: string; shortLabel: string }> = [
  { code: "en", label: "English", shortLabel: "EN" },
  { code: "vi", label: "Tiếng Việt", shortLabel: "VI" },
];

export function isUiLocale(value: unknown): value is UiLocale {
  return value === "en" || value === "vi";
}

function resolveInitialLocale(): UiLocale {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  try {
    const stored = window.localStorage.getItem(UI_LOCALE_STORAGE_KEY);
    if (isUiLocale(stored)) return stored;
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return DEFAULT_LOCALE;
}

function syncDocumentLang(locale: string) {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

const initialLocale = resolveInitialLocale();
syncDocumentLang(initialLocale);

const i18nextOptions: InitOptions = {
  resources: i18nextResources,
  lng: initialLocale,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: supportedLocales,
  defaultNS: "translation",
  interpolation: { escapeValue: false },
  returnObjects: false,
  initAsync: false,
};

void i18n.use(initReactI18next).init(i18nextOptions).catch((error: unknown) => {
  console.error("Failed to initialize i18next", error);
});

export function setUiLocale(locale: UiLocale) {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(UI_LOCALE_STORAGE_KEY, locale);
    } catch {
      // Ignore storage access errors in restricted contexts.
    }
  }
  syncDocumentLang(locale);
  void i18n.changeLanguage(locale);
}

export function getUiLocale(): UiLocale {
  const active = i18n.resolvedLanguage ?? i18n.language;
  return isUiLocale(active) ? active : DEFAULT_LOCALE;
}

export function t(key: string, options: TOptions = {}) {
  return i18n.t(key, options);
}

export const useTranslation = useReactI18nextTranslation;
export { i18n };
