import { clip, clipJson } from '@/lib/ai/untrusted'

/** Room for all offers in the prompt, in characters of the JSON that is sent. */
export const OFFERS_MAX = 60_000
/** The longest message the offer form accepts. The model gets all of it when there is room. */
const MESSAGE_MAX = 2000
/** With more, the prices alone would fill the prompt. */
const COUNT_MAX = 200

type Offer = { id: string; message: string | null }

const jsonSize = (value: unknown) => JSON.stringify(value, null, 2).length

/**
 * Offers for one prompt. Id, price and rating of each stay whole. The messages share the room that is left:
 * short ones stay whole and all long ones get the same limit, so none can take the place of another.
 */
export function fitOffers(all: Offer[]) {
  const offers = all.slice(0, COUNT_MAX).map(({ message, ...offer }) => {
    const visible = clip(message ?? '', Infinity)
    const text = clip(visible, MESSAGE_MAX)
    return { offer, text, size: JSON.stringify(text).length - 2, cut: text !== visible }
  })

  // What everything but the messages takes, as if each were cut and ended with …
  let room = OFFERS_MAX - jsonSize(offers.map(({ offer }) => ({ ...offer, message_truncated: true, message: '…' })))
  let limit = Infinity
  const sizes = offers.map(({ size }) => size).sort((a, b) => a - b)
  for (const [i, size] of sizes.entries()) {
    const share = Math.max(0, Math.floor(room / (sizes.length - i)))
    if (size > share) {
      limit = share
      break
    }
    room -= size
  }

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
