/** Cards under a reply. Everything in them comes from the session, the database or the rate table. */
import 'server-only'

import { PRICING_BENCHMARKS } from '@/lib/agent/skills/pricing-rules'
import type { ConciergeLanguage } from '@/lib/ai/concierge-types'
import { CONCIERGE_SLOTS, type ConciergeCard, type ConciergeSlots } from '@/lib/ai/structured-output'
import { listVerifiedObrtniki } from '@/lib/dal/obrtniki'
import { canSubmit, slotText, type ServiceCategory } from './slots'
import { explainMatch, type MatchEvidence } from './worker'

type Texts = Record<ConciergeLanguage, string>

const SUMMARY_TITLE: Texts = { sl: 'Povzetek povpraševanja', en: 'Summary of your request', hr: 'Sažetak upita', de: 'Zusammenfassung der Anfrage', it: 'Riepilogo della richiesta' }
const PROVIDERS_TITLE: Texts = { sl: 'Preverjeni mojstri', en: 'Verified professionals', hr: 'Provjereni majstori', de: 'Geprüfte Handwerker', it: 'Professionisti verificati' }
const RATE_LABEL: Texts = { sl: 'Okvirna urna postavka', en: 'Indicative hourly rate', hr: 'Okvirna satnica', de: 'Ungefährer Stundensatz', it: 'Tariffa oraria indicativa' }
const RATE_NOTE: Texts = {
  sl: 'Okvirno, po internih pravilih – ne zavezuje.',
  en: 'Indicative, based on internal rules – not binding.',
  hr: 'Okvirno, prema internim pravilima – nije obvezujuće.',
  de: 'Ungefähr, nach internen Regeln – unverbindlich.',
  it: 'Indicativo, secondo regole interne – non vincolante.',
}
export const NO_PROVIDERS: Texts = {
  sl: 'Za to kategorijo trenutno nimamo dovolj mojstrov – oddaj povpraševanje in javimo ti, ko se javi kdo.',
  en: 'We do not have enough professionals in this category right now – submit a request and we will let you know when someone responds.',
  hr: 'Za ovu kategoriju trenutačno nemamo dovoljno majstora – pošalji upit i javit ćemo ti kad se netko javi.',
  de: 'Für diese Kategorie haben wir derzeit nicht genug Handwerker – senden Sie eine Anfrage und wir melden uns, sobald jemand antwortet.',
  it: 'Al momento non abbiamo abbastanza professionisti in questa categoria – invia una richiesta e ti avviseremo quando qualcuno risponde.',
}

// The rates in pricing-rules.ts are NOT confirmed by the business. Show them only as
// indicative, never as a price. A category without its own rule gets no card: the
// 'default' rule is a guess.
function rateCard(category: string, language: ConciergeLanguage): ConciergeCard[] {
  if (category === 'default' || !Object.hasOwn(PRICING_BENCHMARKS, category)) return []
  const { minHourly, maxHourly, currency } = PRICING_BENCHMARKS[category]
  return [{
    type: 'price',
    label: RATE_LABEL[language],
    range_min: minHourly,
    range_max: maxHourly,
    currency,
    unit: 'hour',
    note: RATE_NOTE[language],
  }]
}

const words = (text: string) =>
  ` ${text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `

/** Verified craftsmen of the category: the same place first, then by rating. */
async function providersCard(category: ServiceCategory, location: string, language: ConciergeLanguage): Promise<{ cards: ConciergeCard[]; matches: MatchEvidence[] }> {
  const place = words(location)
  const shown = (await listVerifiedObrtniki({ kategorija: category.slug, limit: 100 }))
    .filter((master) => master.is_verified)
    .map((master) => {
      const city = master.profiles.location_city?.trim() || null
      return {
        near: Boolean(city && place.includes(words(city))),
        master,
        provider: {
          id: master.id,
          name: master.business_name,
          category: category.name,
          city,
          rating: master.total_reviews > 0 ? Number(master.avg_rating) : null,
        },
      }
    })
    .sort((a, b) => Number(b.near) - Number(a.near) || (b.provider.rating ?? 0) - (a.provider.rating ?? 0))
    .slice(0, 3)
  const providers = shown.map(({ provider }) => provider)
  return {
    cards: providers.length ? [{ type: 'providers', title: PROVIDERS_TITLE[language], providers }] : [],
    matches: shown.map(({ master, near }) => explainMatch(master, category.name, near)),
  }
}

/**
 * The rate as soon as the category is known; the summary and craftsmen once the
 * description and the place are known too. `warning` belongs in the reply;
 * `matches` says why the craftsmen on the card were chosen and is only for the trace.
 */
export async function buildCards(
  slots: ConciergeSlots,
  categories: ServiceCategory[],
  language: ConciergeLanguage
): Promise<{ cards: ConciergeCard[]; warning: string; matches: MatchEvidence[] }> {
  const category = categories.find(({ slug }) => slug === slots.category)
  if (!category) return { cards: [], warning: '', matches: [] }
  const rate = rateCard(category.slug, language)
  if (!canSubmit(slots) || !slots.location) return { cards: rate, warning: '', matches: [] }

  const { cards: providers, matches } = await providersCard(category, slots.location, language)
  const known = CONCIERGE_SLOTS.filter((slot) => slots[slot])
  return {
    cards: [
      {
        type: 'summary',
        title: SUMMARY_TITLE[language],
        slots: Object.fromEntries(known.map((slot) => [slot, slotText(slot, slots, categories, language)])),
      },
      ...rate,
      ...providers,
    ],
    warning: providers.length ? '' : NO_PROVIDERS[language],
    matches,
  }
}
