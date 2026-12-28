import 'server-only'

import { listVerifiedObrtniki, type ObrtnikiPublic } from '@/lib/dal/obrtniki'
import type { ConciergeIntent } from './planner'
import { logExplorationEvent } from './trace'

export interface MatchEvidence {
  masterId: string
  /** 0-80: category 25 + city 25 + rating 20 + availability 10. */
  score: number
  /** Hourly rate in EUR, null when the craftsman has not set one. */
  price: number | null
  availability: 'available' | 'unavailable'
  /** Kilometres; null because the catalogue query has no coordinates. */
  distance: number | null
  reasons: string[]
}

export interface ConciergeMatch extends MatchEvidence {
  name: string
  city: string | null
  rating: number
  reviews: number
}

const MAX_MATCHES = 3
const CATALOG_LIMIT = 100 // the DAL's maximum; applied after the category filter

export function explainMatch(master: ObrtnikiPublic, categoryName: string, sameCity: boolean): ConciergeMatch {
  const city = master.profiles.location_city
  const rating = Number(master.avg_rating) || 0
  const reviews = master.total_reviews || 0
  // Same rating curve and weights as smartMatchingAgent.
  const ratingScore = rating < 3 ? 0 : Math.min(20, ((rating - 3) / 2) * 20)

  const reasons = ['Preverjen mojster', `Ustreza kategoriji ${categoryName}`]
  if (sameCity) reasons.push(`Isti kraj: ${city}`)
  if (reviews > 0) reasons.push(`Ocena ${rating.toFixed(1)}/5 (${reviews})`)
  if (master.is_available) reasons.push('Na voljo za nova dela')

  return {
    masterId: master.id,
    score: Math.round((25 + (sameCity ? 25 : 0) + ratingScore + (master.is_available ? 10 : 0)) * 10) / 10,
    price: master.hourly_rate ?? null,
    availability: master.is_available ? 'available' : 'unavailable',
    distance: null,
    reasons,
    name: master.business_name,
    city,
    rating,
    reviews,
  }
}

/** Read only: unlike smartMatchingAgent it needs no saved inquiry and notifies nobody. */
export async function findMatches(intent: ConciergeIntent): Promise<ConciergeMatch[]> {
  const query = { kategorija: intent.category.slug, limit: CATALOG_LIMIT }
  let masters = intent.location ? await listVerifiedObrtniki({ ...query, lokacija: intent.location }) : []
  if (masters.length === 0) masters = await listVerifiedObrtniki(query)

  const matches = masters
    .filter((m) => m.is_verified === true) // business rule: never recommend an unverified craftsman
    .map((m) => {
      const sameCity = Boolean(intent.location && m.profiles.location_city?.toLowerCase() === intent.location.toLowerCase())
      return explainMatch(m, intent.category.name, sameCity)
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHES)

  await logMatches(intent.requestId, { user_id: intent.userId }, intent.category.slug, matches)

  return matches
}

/** One match_found per craftsman, in the order in which they are shown. */
export async function logMatches(
  requestId: string,
  owner: { user_id?: string },
  category: string,
  matches: MatchEvidence[]
): Promise<void> {
  await Promise.all(
    matches.map(({ masterId, score, price, availability, distance, reasons }, i) =>
      logExplorationEvent(requestId, 'match_found', {
        ...owner,
        category,
        rank: i + 1,
        masterId,
        score,
        price,
        availability,
        distance,
        reasons,
      })
    )
  )
}
