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
const CATALOG_LIMIT = 100 // the category filter runs after this limit in the DAL

function score(master: ObrtnikiPublic, intent: ConciergeIntent): ConciergeMatch {
  const city = master.profiles.location_city
  const sameCity = Boolean(intent.location && city?.toLowerCase() === intent.location.toLowerCase())
  const rating = Number(master.avg_rating) || 0
  const reviews = master.total_reviews || 0
  // Same rating curve and weights as smartMatchingAgent.
  const ratingScore = rating < 3 ? 0 : Math.min(20, ((rating - 3) / 2) * 20)

  const reasons = ['Preverjen mojster', `Ustreza kategoriji ${intent.category.name}`]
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
    .map((m) => score(m, intent))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHES)

  await Promise.all(
    matches.map(({ masterId, score, price, availability, distance, reasons }, i) =>
      logExplorationEvent(intent.requestId, 'match_found', {
        user_id: intent.userId,
        category: intent.category.slug,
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

  return matches
}
