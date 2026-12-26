import { detectLanguage } from '@/lib/ai/concierge-language'

it.each([
  ['de', 'In meinem Bad ist eine Steckdose kaputt. Ich wohne in Maribor und es ist dringend, heute noch.'],
  ['de', 'Was kostet es, eine Wohnung zu streichen?'],
  ['de', 'Meine Heizung funktioniert nicht'],
  ['en', 'My kitchen sink is leaking'],
  ['en', 'What does it cost to paint a flat in Koper?'],
  ['en', 'Who are you?'],
  ['hr', 'Curi mi voda u stanu, gdje mogu naći majstora?'],
  ['hr', 'Trebam električara danas'],
  ['hr', 'Koliko košta popravak krova u Zagrebu?'],
  ['it', 'Il rubinetto della cucina perde acqua'],
  ['it', 'Vorrei imbiancare la casa a Capodistria'],
  ['it', 'Quanto costa rifare il tetto?'],
  ['sl', 'Pušča cev pod umivalnikom'],
  ['sl', 'Koliko stane beljenje 60 m2 stanovanja v Kopru?'],
  ['sl', 'Kdo ste in kako deluje LiftGO?'],
  ['sl', 'V kopalnici ne dela luč, treba je zamenjati stikalo'],
  ['sl', 'Rad bi obnovil kuhinjo, ali lahko pride kdo na ogled?'],
])('%s: %s', (language, text) => {
  // The widget sends Slovenian or English, whatever the visitor writes.
  for (const usual of ['sl', 'en'] as const) expect(detectLanguage(text, usual)).toBe(language)
})

it('keeps the usual language when the text does not show it', () => {
  for (const usual of ['sl', 'en', 'hr', 'de', 'it'] as const) {
    for (const text of ['Ljubljana', '6000 Koper', '', '100 €']) expect(detectLanguage(text, usual)).toBe(usual)
  }
  expect(detectLanguage('Koliko?', 'hr')).toBe('hr')
})
