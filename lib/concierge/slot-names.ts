/** Names of the collected details. Apart from slots.ts, so that the widget does not load the server's code. */
import type { ConciergeLanguage } from '@/lib/ai/concierge-types'
import type { ConciergeAction, ConciergeSlot } from '@/lib/ai/structured-output'

export const SLOT_NAMES: Record<ConciergeSlot, Record<ConciergeLanguage, string>> = {
  category: { sl: 'Kategorija', en: 'Category', hr: 'Kategorija', de: 'Kategorie', it: 'Categoria' },
  description: { sl: 'Opis', en: 'Description', hr: 'Opis', de: 'Beschreibung', it: 'Descrizione' },
  location: { sl: 'Lokacija', en: 'Location', hr: 'Lokacija', de: 'Ort', it: 'Luogo' },
  urgency: { sl: 'Nujnost', en: 'Urgency', hr: 'Hitnost', de: 'Dringlichkeit', it: 'Urgenza' },
  budget: { sl: 'Proračun', en: 'Budget', hr: 'Proračun', de: 'Budget', it: 'Budget' },
}

/** Details that the buttons of a reply ask for, for example ['lokacija', 'nujnost']. */
export function missingDetails(actions: ConciergeAction[], language: ConciergeLanguage): string[] {
  const slots = actions.map((action) => (action.type === 'fill_slot' ? action.slot : action.payload?.slot))
  return [...new Set(slots)].flatMap((slot) => SLOT_NAMES[slot as ConciergeSlot]?.[language].toLowerCase() ?? [])
}
