import { fairLimit } from '@/lib/ai/fair-share'
import { clip, clipJson } from '@/lib/ai/untrusted'

/** Room for all offers in the prompt, in characters of the JSON that is sent. */
export const OFFERS_MAX = 60_000
/** The longest message the offer form accepts. The model gets all of it when there is room. */
const MESSAGE_MAX = 2000
/** Part of the room that ids, prices and names may take. Offers above it are left out and counted. */
const FACTS_PART = 0.8
const COUNT_MAX = 200

type Offer = { id: string; message: string | null }

const jsonSize = (value: unknown) => JSON.stringify(value, null, 2).length
const bare = (offer: object) => ({ ...offer, message_truncated: true, message: '…' })

function countThatFits(offers: Offer[], max: number): number {
  let size = 0
  let count = 0
  for (const offer of offers.slice(0, COUNT_MAX)) {
    size += jsonSize([bare(offer)])
    if (size > max * FACTS_PART) break
    count++
  }
  return count
}

/**
 * Offers for one prompt. All fields except the message stay whole, so
 * give names a limit of their own first. The messages share the room that is left:
 * short ones stay whole and all long ones get the same limit, so none can take the place of another.
 */
export function fitOffers(all: Offer[], max = OFFERS_MAX) {
  const offers = all.slice(0, countThatFits(all, max)).map(({ message, ...offer }) => {
    const visible = clip(message ?? '', Infinity)
    const text = clip(visible, MESSAGE_MAX)
    return { offer, text, size: JSON.stringify(text).length - 2, cut: text !== visible }
  })

  // What everything but the messages takes, as if each were cut and ended with …
  const room = max - jsonSize(offers.map(({ offer }) => bare(offer)))
  const limit = fairLimit(offers.map(({ size }) => size), room)

  const fitted = offers.map(({ offer, text, cut }) => {
    const message = clipJson(text, limit)
    return { ...offer, ...(cut || message.cut ? { message_truncated: true } : {}), message: message.text }
  })
  return {
    offers: fitted,
    /** Offers of which the model gets only the beginning of the message */
    cut: fitted.filter((offer) => 'message_truncated' in offer).length,
    /** Offers the model does not get at all */
    omitted: all.length - offers.length,
  }
}

/** What the model must know about offers it gets only in part, or not at all. Goes outside the data. */
export function missingNotice({ cut, omitted }: ReturnType<typeof fitOffers>, warningsField: string): string {
  return [
    cut > 0 && `Pri ponudbah z "message_truncated": true (${cut}) konec sporočila manjka. Ne trdi, da nečesa ne navajajo, in to zapiši v ${warningsField}.`,
    omitted > 0 && `Manjka ${omitted} ponudb. Primerjava ni popolna; to zapiši v ${warningsField} in ne trdi, da je katera najboljša od vseh.`,
  ].filter(Boolean).join('\n')
}

/** What the customer must know when the model did not see, or did not list, everything. */
export function comparisonWarnings({ offers, cut, omitted }: ReturnType<typeof fitOffers>, table: Array<Record<string, unknown>>): string[] {
  // The model sometimes writes more than the id, such as "ID: …"
  const listed = table.map((row) => String(row.offerId ?? '').toLowerCase()).join('\n')
  const unlisted = offers.length > 1 ? offers.filter(({ id }) => !listed.includes(id.toLowerCase())).length : 0
  return [
    cut > 0 && `Primerjava ni popolna: AI ni prebral celotnega sporočila (število takih ponudb: ${cut}). Pred odločitvijo preberite celotne ponudbe.`,
    omitted > 0 && `Primerjava ni popolna: ponudb je preveč, zato AI vseh ni pregledal (število izpuščenih: ${omitted}).`,
    unlisted > 0 && `Primerjava ni popolna: AI v tabeli ni navedel vseh ponudb (manjka jih: ${unlisted}).`,
  ].filter((warning): warning is string => !!warning)
}

/** Room for the comparison a customer starts on the page of a request. */
export const COMPARISON_MAX = 20_000
const BUSINESS_NAME_MAX = 100

/** Columns that describeOffer() needs. */
export const OFFER_COLUMNS = `
        id,
        message,
        price_estimate,
        price_type,
        available_date,
        status,
        created_at,
        obrtnik:obrtnik_profiles(
          business_name,
          avg_rating,
          total_reviews,
          is_verified,
          response_time_hours
        )
      `

/** An offer from the database as the model sees it. The name has its own limit, because a craftsman writes it. */
export function describeOffer(p: any): Offer & Record<string, unknown> {
  const o = p.obrtnik
  return {
    id: p.id,
    mojster: clip(o?.business_name || 'Neznan', BUSINESS_NAME_MAX),
    ocena: `${o?.avg_rating?.toFixed(1) || 'N/A'}/5 (${o?.total_reviews || 0} ocen)`,
    verificiran: o?.is_verified ? 'Da' : 'Ne',
    odzivni_cas: o?.response_time_hours ? `${o.response_time_hours}h` : 'N/A',
    cena: p.price_estimate ? `${p.price_estimate} EUR` : 'Po dogovoru',
    vrsta_cene: p.price_type === 'fiksna' ? 'fiksna' : p.price_type === 'ocena' ? 'ocena' : 'po ogledu',
    razpolozljivost: p.available_date ? new Date(p.available_date).toLocaleDateString('sl-SI') : 'Ni navedena',
    message: p.message || 'Ni sporočila',
  }
}
