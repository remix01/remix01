import type { ConciergeLanguage } from '@/lib/ai/concierge-types'

/** Typical words of a request, also as a part of a longer word. */
const STEMS: Record<ConciergeLanguage, string[]> = {
  sl: ['koliko', 'zanima', 'kopalnic', 'pipa', 'streh', 'mojst', 'rabim', 'prosim', 'potrebuj', 'pušča', 'vtičnic', 'stanovanj', 'popravil', 'vodovod'],
  en: ['how much', 'need', 'bathroom', 'quote', 'plumber', 'electrician', 'roof', 'kitchen', 'leak', 'apartment'],
  hr: ['koliko', 'trebam', 'kupaonic', 'vodoinstalater', 'ponuda', 'majstor', 'utičnic', 'popravak', 'procuri', 'cijev'],
  de: ['wie viel', 'brauche', 'badezimmer', 'angebot', 'klempner', 'dach', 'steckdose', 'wohnung', 'kaputt', 'küche', 'handwerker'],
  it: ['quanto', 'bagno', 'preventivo', 'idraulico', 'elettricista', 'tetto', 'cucina', 'appartamento', 'perde acqua', 'presa'],
}

/**
 * Common short words, compared as whole words. Words that two of the languages
 * share are left out, for example "in", "je", "so", "do", "will" and "treba".
 */
const WORDS: Record<ConciergeLanguage, string[]> = {
  sl: ['sem', 'kaj', 'kje', 'kdo', 'kdaj', 'ki', 'ker', 'pri', 'lahko', 'želim', 'rad', 'rada', 'v', 'iz', 'ali', 'imamo', 'hiša', 'hiši', 'nujno', 'danes', 'jutri', 'bom', 'mi', 'hvala'],
  en: ['the', 'is', 'are', 'my', 'i', "i'm", 'and', 'of', 'for', 'with', 'have', 'has', 'can', 'you', 'what', 'who', 'where', 'does', 'it', 'not', 'please', 'today', 'house', 'would', 'like', 'fix'],
  hr: ['što', 'gdje', 'tko', 'kada', 'nije', 'koji', 'koja', 'u', 'mogu', 'može', 'želim', 'hitno', 'danas', 'sutra', 'kuća', 'kući', 'bih', 'stanu', 'cijena', 'ili', 'mi', 'hvala'],
  de: ['ich', 'der', 'das', 'und', 'ist', 'ein', 'eine', 'einen', 'einem', 'mein', 'meine', 'meinem', 'meiner', 'nicht', 'mit', 'für', 'bei', 'wir', 'kann', 'können', 'wer', 'sie', 'es', 'im', 'heute', 'bitte', 'kostet', 'haus', 'dringend'],
  it: ['il', 'la', 'che', 'di', 'un', 'una', 'per', 'è', 'ho', 'mio', 'mia', 'nel', 'nella', 'del', 'della', 'non', 'con', 'chi', 'come', 'dove', 'casa', 'oggi', 'vorrei', 'bisogno', 'si', 'mi', 'grazie'],
}

/** The language of the text. `fallback` applies when the text does not show it, for example a name of a town. */
export function detectLanguage(input: string, fallback: ConciergeLanguage = 'sl'): ConciergeLanguage {
  const text = input.toLowerCase().normalize('NFC')
  const words = new Set(text.match(/[\p{L}']+/gu))
  const languages = Object.keys(STEMS) as ConciergeLanguage[]
  const score = (language: ConciergeLanguage) =>
    STEMS[language].filter((stem) => text.includes(stem)).length + WORDS[language].filter((word) => words.has(word)).length

  const best = Math.max(...languages.map(score))
  return score(fallback) === best ? fallback : languages.find((language) => score(language) === best) ?? fallback
}
