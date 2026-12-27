/** The five supported languages. Everything else in the app reads this list. */
export const LANGUAGES = {
  bn: { label: "বাংলা", name: "Bengali", font: "Noto Sans Bengali" },
  en: { label: "English", name: "English", font: "Noto Sans" },
  hi: { label: "हिन्दी", name: "Hindi", font: "Noto Sans Devanagari" },
  kn: { label: "ಕನ್ನಡ", name: "Kannada", font: "Noto Sans Kannada" },
  te: { label: "తెలుగు", name: "Telugu", font: "Noto Sans Telugu" },
} as const;

export type Lang = keyof typeof LANGUAGES;

export function isLang(value: string): value is Lang {
  return Object.hasOwn(LANGUAGES, value);
}
