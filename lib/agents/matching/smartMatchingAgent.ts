/**
 * Smart Matching Agent — Production v3
 *
 * MATCH SCORE (0–100 base, then subscription multiplier):
 *   25 pts  — Category match (exact)
 *   25 pts  — City proximity (Haversine, hard filter >75km)
 *   20 pts  — Response speed (avg response_time_hours)
 *   20 pts  — Review score (avg_rating 0–5)
 *   10 pts  — Activity status (online/offline/busy)
 *   ×1.0–1.5 — Subscription tier boost multiplier
 *
 * Hard filters (disqualify before scoring):
 *   • Must be verified
 *   • is_available = true, is_busy = false
 *   • Category in obrtnik's categories
 *   • Distance ≤ min(contractor.service_radius_km, MAX_HARD_RADIUS_KM)
 *   • active_lead_count < max_active_leads
 *
 * Returns: top MAX_MATCHES partners, sorted by finalScore DESC
 * Logs:    matching_logs table + console structured log
 */

import { createAdminClient } from '@/lib/supabase/server'
import type { ScoringPipelineVersion, ScoringReason, ScoringResult } from '@/lib/services/matchingScoringContract'
import { buildScoringAudit } from '@/lib/services/matchingScoringContract'
import { sendNotification } from '@/lib/notifications'
import { isFeatureEnabled } from '@/lib/features/agentFlags'
import { distanceKm as kmBetween, locateCity, normalizeCity, toCoordinates, type Coordinates } from '@/lib/geo/slovenia'
import { geocodeLocation } from '@/lib/google/geocoding'

export const MAX_HARD_RADIUS_KM = 75   // never send leads beyond 75km
export const MAX_MATCHES = 5            // top N to notify
export const LEAD_SLA_HOURS = 4        // hours contractor has to respond
const MIN_MATCHES_BEFORE_FALLBACK = 3
const FALLBACK_RADIUS_MULTIPLIER = 1.5
const FALLBACK_MIN_RATING = 2.5

export interface MatchBreakdown {
  categoryScore: number       // 0–25
  locationScore: number       // 0–25
  responseScore: number       // 0–20
  ratingScore: number         // 0–20
  activityScore: number       // 0–10
  subscriptionBoost: number   // points added by multiplier
  baseScore: number           // sum before boost
}

export interface MatchResult {
  partnerId: string
  businessName: string
  city: string | null
  rating: number
  isVerified: boolean
  /** Reviews behind `rating`; 0 means a new craftsman, whose rating says nothing */
  totalReviews: number
  /** Measured response time; null when there is none yet (estimatedResponseMinutes is then a default) */
  responseTimeHours: number | null
  score: number               // final (boosted) score
  breakdown: MatchBreakdown
  distanceKm: number
  estimatedResponseMinutes: number
  subscriptionTier: string
  rank: number
}

/**
 * What a search may cause besides its result. All are on for a new request; a customer who
 * only looks at recommendations, as often as they like, must not alert anyone.
 */
export interface MatchingEffects {
  /** Tell the admins when nobody fits */
  alertAdmins?: boolean
  /** Write a row to matching_logs */
  log?: boolean
  /** Look up an unknown town with the paid geocoder */
  geocode?: boolean
}

interface MatchingInput {
  requestId: string
  /** Defaults to the category stored on the povpraševanje */
  categoryId?: string | null
  /** Optional. Without them the location is derived from the povpraševanje. */
  lat?: number | null
  lng?: number | null
}

// ─── Score functions (each returns 0–max) ────────────────────────────────────

function scoreCategory(partnerCategories: string[], requestCategoryId: string): number {
  return partnerCategories.includes(requestCategoryId) ? 25 : 0
}

/**
 * 25 pts max.  Linear within service radius, drops to 0 beyond MAX_HARD_RADIUS_KM.
 * <5km=25  <15km=20  <30km=15  <50km=8  <75km=3  else=0
 */
function scoreLocation(distanceKm: number, serviceRadiusKm: number): number {
  const effectiveMax = Math.min(serviceRadiusKm, MAX_HARD_RADIUS_KM)
  if (distanceKm > effectiveMax) return 0
  if (distanceKm < 5) return 25
  if (distanceKm < 15) return 20
  if (distanceKm < 30) return 15
  if (distanceKm < 50) return 8
  if (distanceKm < 75) return 3
  return 0
}

/**
 * 20 pts max.  Lower response time = higher score.
 * response_time_hours: <1h=20  <4h=15  <8h=10  <24h=5  >=24h=0
 */
function scoreResponse(responseTimeHours: number | null): number {
  if (!responseTimeHours || responseTimeHours >= 24) return 0
  if (responseTimeHours < 1) return 20
  if (responseTimeHours < 4) return 15
  if (responseTimeHours < 8) return 10
  if (responseTimeHours < 24) return 5
  return 0
}

/**
 * 20 pts max.  avg_rating 0–5.
 * <3.0 = disqualified upstream
 * 3.0=0  4.0=10  4.5=15  5.0=20
 */
function scoreRating(avgRating: number): number {
  if (avgRating < 3.0) return 0
  if (avgRating >= 5.0) return 20
  return ((avgRating - 3.0) / 2.0) * 20
}

/**
 * 10 pts max.  Measures real-time availability.
 * online + not busy = 10
 * offline + not busy = 5   (available but not actively online)
 * busy               = 0   (filtered upstream anyway, but included for completeness)
 */
function scoreActivity(isOnline: boolean, isBusy: boolean): number {
  if (isBusy) return 0
  return isOnline ? 10 : 5
}

/**
 * Subscription tier multiplier.
 * START=1.0x  PRO=1.2x  ELITE=1.4x  ENTERPRISE=1.5x
 */
function subscriptionMultiplier(tier: string | null): number {
  switch (tier?.toLowerCase()) {
    case 'pro': return 1.2
    case 'elite': return 1.4
    case 'enterprise': return 1.5
    default: return 1.0
  }
}

// ─── Internal types ───────────────────────────────────────────────────────────

interface ServiceArea {
  city: string
  point: Coordinates | null
  radiusKm: number
}

interface Place {
  city: string
  point: Coordinates | null
}

interface PartnerCandidate {
  id: string
  is_online: boolean
  avg_rating: number
  total_reviews: number
  response_time_hours: number | null
  service_radius_km: number
  max_active_leads: number
  active_lead_count: number
  business_name: string
  city: string | null
  /** Where the craftsman works: the home town and any active service areas */
  areas: ServiceArea[]
  subscription_tier: string
  categories: string[]
  // Rec 4: round-robin + inactivity
  last_lead_assigned_at: string | null
  recent_inactivity_count: number  // expired/declined leads in last 7 days
  // Rec 7: vacation mode + daily limit
  vacation_mode: boolean
  daily_lead_limit: number
  daily_leads_today: number
  daily_leads_reset_at: string | null
}

interface ScoredPartner {
  partnerId: string
  businessName: string
  city: string | null
  rating: number
  isVerified: boolean
  totalReviews: number
  responseTimeHours: number | null
  score: number
  breakdown: MatchBreakdown
  distanceKm: number
  estimatedResponseMinutes: number
  subscriptionTier: string
  scoringResult: ScoringResult
}

interface MatchResultInternal extends MatchResult {
  scoringResult: ScoringResult
}

// ─── Location ─────────────────────────────────────────────────────────────────

const DEFAULT_RADIUS_KM = 25  // same as the column default

function homeCity(row: any): string | null {
  return row.location_city?.trim() || row.profile?.location_city?.trim() || null
}

function serviceAreas(row: any): ServiceArea[] {
  const areas: ServiceArea[] = []
  const city = homeCity(row)
  if (city) {
    areas.push({ city, point: locateCity(city), radiusKm: row.service_radius_km || DEFAULT_RADIUS_KM })
  }
  for (const area of row.service_areas ?? []) {
    if (area.is_active === false) continue
    areas.push({
      city: area.city,
      point: toCoordinates(area.lat, area.lng) ?? locateCity(area.city),
      radiusKm: area.radius_km || DEFAULT_RADIUS_KM,
    })
  }
  return areas
}

/**
 * The closest service area that reaches the place, or null. When coordinates of
 * either side are unknown only the same town counts: a craftsman whose location
 * we do not know must not pass as "nearby".
 */
function coverage(
  areas: ServiceArea[],
  place: Place,
  radiusMultiplier: number
): { distanceKm: number; radiusKm: number } | null {
  let best: { distanceKm: number; radiusKm: number } | null = null
  for (const area of areas) {
    const sameCity = !!normalizeCity(place.city) && normalizeCity(area.city) === normalizeCity(place.city)
    let distance: number
    if (area.point && place.point) distance = kmBetween(place.point, area.point)
    else if (sameCity) distance = 0
    else continue

    const limit = Math.min(area.radiusKm * radiusMultiplier, MAX_HARD_RADIUS_KM)
    if (distance > limit) continue
    if (!best || distance < best.distanceKm) best = { distanceKm: distance, radiusKm: limit }
  }
  return best
}

async function resolvePlace(
  city: string | null,
  stored: Coordinates | null,
  geocode = true
): Promise<Place> {
  const known = stored ?? locateCity(city)
  if (known || !city || !geocode) return { city: city ?? '', point: known }
  const geocoded = await geocodeLocation(city)
  return { city, point: toCoordinates(geocoded?.lat, geocoded?.lng) }
}

// ─── Ranking ──────────────────────────────────────────────────────────────────

interface RankInput {
  categoryId: string
  place: Place
  requestId?: string
}

/** Loads, filters and scores craftsmen. Reads only; best match first. */
async function rankCraftsmen(input: RankInput) {
  const supabase = createAdminClient()

  // 2. Fetch candidates: verified, available, not busy, not on vacation
  const { data: rawPartners, error: partnersError } = await supabase
    .from('obrtnik_profiles')
    .select(`
      id,
      business_name,
      location_city,
      is_verified,
      is_available,
      is_online,
      is_busy,
      avg_rating,
      total_reviews,
      response_time_hours,
      service_radius_km,
      max_active_leads,
      active_lead_count,
      vacation_mode,
      daily_lead_limit,
      daily_leads_today,
      daily_leads_reset_at,
      last_lead_assigned_at,
      profile:profiles(location_city, subscription_tier),
      service_areas(city, radius_km, lat, lng, is_active),
      obrtnik_categories!obrtnik_id(category_id)
    `)
    .eq('is_verified', true)
    .eq('is_available', true)
    .eq('is_busy', false)
    .eq('vacation_mode', false)

  if (partnersError || !rawPartners) {
    throw new Error(`Obrtnike ni bilo mogoče naložiti: ${partnersError?.message ?? 'ni podatkov'}`)
  }

  // 3. Fetch recent inactivity counts (expired/declined in last 7 days) for Rec 4
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const { data: inactivityData } = await (supabase as any)
    .from('lead_assignments')
    .select('obrtnik_id')
    .in('status', ['expired', 'declined'])
    .gt('assigned_at', sevenDaysAgo)

  const inactivityMap = new Map<string, number>()
  for (const row of inactivityData ?? []) {
    inactivityMap.set(row.obrtnik_id, (inactivityMap.get(row.obrtnik_id) ?? 0) + 1)
  }

  // 4. Transform
  const partners: PartnerCandidate[] = rawPartners.map((p: any) => ({
    id: p.id as string,
    business_name: (p.business_name as string) || 'Obrtnik',
    city: homeCity(p),
    areas: serviceAreas(p),
    is_online: p.is_online as boolean,
    avg_rating: (p.avg_rating as number) || 0,
    total_reviews: (p.total_reviews as number) || 0,
    response_time_hours: p.response_time_hours as number | null,
    service_radius_km: (p.service_radius_km as number) || DEFAULT_RADIUS_KM,
    max_active_leads: (p.max_active_leads as number) || 3,
    active_lead_count: (p.active_lead_count as number) || 0,
    subscription_tier: ((p.profile as any)?.subscription_tier as string) || 'start',
    categories: ((p.obrtnik_categories as any[]) || []).map((c: any) => c.category_id as string),
    last_lead_assigned_at: p.last_lead_assigned_at as string | null,
    recent_inactivity_count: inactivityMap.get(p.id as string) ?? 0,
    vacation_mode: !!(p.vacation_mode),
    daily_lead_limit: (p.daily_lead_limit as number) || 0,
    daily_leads_today: (p.daily_leads_today as number) || 0,
    daily_leads_reset_at: p.daily_leads_reset_at as string | null,
  }))

  // 5. Hard filters with progressive fallback
  const fallbackSteps: string[] = []
  const allowLeadCapSkip = await isFeatureEnabled('fallback.allow_lead_cap_skip', true)

  function isDailyLimitReached(p: PartnerCandidate): boolean {
    if (p.daily_lead_limit === 0) return false
    const resetDate = p.daily_leads_reset_at ? new Date(p.daily_leads_reset_at).toDateString() : null
    const today = new Date().toDateString()
    if (resetDate !== today) return false
    return p.daily_leads_today >= p.daily_lead_limit
  }

  function applyFilters(opts: {
    radiusMultiplier: number
    minRating: number
    ignoreLeadCapForPremium: boolean  // PRO+ only — START is never in fallback 3
  }): PartnerCandidate[] {
    return partners.filter((p) => {
      if (!p.categories.includes(input.categoryId)) return false
      if (p.total_reviews > 0 && p.avg_rating < opts.minRating) return false
      if (isDailyLimitReached(p)) return false
      if (p.active_lead_count >= p.max_active_leads) {
        if (!opts.ignoreLeadCapForPremium) return false
        const tier = p.subscription_tier.toLowerCase()
        // Rec 1: START tier is NEVER included in fallback step 3
        if (tier === 'start' || tier === '') return false
        if (tier !== 'pro' && tier !== 'elite' && tier !== 'enterprise') return false
      }
      return coverage(p.areas, input.place, opts.radiusMultiplier) !== null
    })
  }

  let eligible = applyFilters({ radiusMultiplier: 1, minRating: 3.0, ignoreLeadCapForPremium: false })

  if (eligible.length < MIN_MATCHES_BEFORE_FALLBACK) {
    fallbackSteps.push('expand_radius_150pct')
    eligible = applyFilters({ radiusMultiplier: FALLBACK_RADIUS_MULTIPLIER, minRating: 3.0, ignoreLeadCapForPremium: false })
  }
  if (eligible.length < MIN_MATCHES_BEFORE_FALLBACK) {
    fallbackSteps.push('lower_min_rating_2.5')
    eligible = applyFilters({ radiusMultiplier: FALLBACK_RADIUS_MULTIPLIER, minRating: FALLBACK_MIN_RATING, ignoreLeadCapForPremium: false })
  }
  if (eligible.length < MIN_MATCHES_BEFORE_FALLBACK && allowLeadCapSkip) {
    fallbackSteps.push('ignore_lead_cap_premium')
    const withinCap = new Set(eligible.map((p) => p.id))
    eligible = applyFilters({ radiusMultiplier: FALLBACK_RADIUS_MULTIPLIER, minRating: FALLBACK_MIN_RATING, ignoreLeadCapForPremium: true })
    // Rec 1: warn about PRO+ partners added due to fallback step 3
    const overCapPartners = eligible.filter((p) => !withinCap.has(p.id))
    if (overCapPartners.length > 0) {
      console.warn(JSON.stringify({
        level: 'warn',
        event: 'fallback_step3_over_cap',
        requestId: input.requestId ?? null,
        overCapPartnerIds: overCapPartners.map(p => p.id),
        note: 'PRO+ assigned despite active_lead_count >= max; START excluded',
      }))
    }
  }

  // 6. Score (with inactivity penalty + round-robin tiebreaker, Rec 4)
  const INACTIVITY_THRESHOLD = 2   // 2+ expired/declined in 7 days → -10 pts
  const INACTIVITY_PENALTY   = 10

  const scored: ScoredPartner[] = eligible
    .map((p: PartnerCandidate) => {
      const area = coverage(p.areas, input.place, FALLBACK_RADIUS_MULTIPLIER)!
      const distanceKm = Math.round(area.distanceKm * 10) / 10

      const categoryScore = scoreCategory(p.categories, input.categoryId)
      const locationScore = scoreLocation(distanceKm, area.radiusKm)
      const responseScore = scoreResponse(p.response_time_hours)
      const ratingScore = Math.round(scoreRating(p.avg_rating) * 10) / 10
      const activityScore = scoreActivity(p.is_online, false)

      // Inactivity penalty: partner that frequently ignores leads gets lower priority
      const inactivityPenalty = p.recent_inactivity_count >= INACTIVITY_THRESHOLD ? INACTIVITY_PENALTY : 0

      const baseScore = categoryScore + locationScore + responseScore + ratingScore + activityScore - inactivityPenalty

      const multiplier = subscriptionMultiplier(p.subscription_tier)
      const finalScore = Math.round(Math.max(0, baseScore) * multiplier * 100) / 100
      const subscriptionBoost = Math.round((finalScore - Math.max(0, baseScore)) * 100) / 100

      const reasons: ScoringReason[] = [
        { code: 'category', message: 'Category match', impact: categoryScore },
        { code: 'location', message: `Distance ${distanceKm}km`, impact: locationScore },
        { code: 'response', message: p.response_time_hours ? `Response ${p.response_time_hours}h` : 'No response time yet', impact: responseScore },
        { code: 'rating', message: p.total_reviews > 0 ? `Rating ${p.avg_rating.toFixed(1)}/5` : 'No reviews yet', impact: ratingScore },
        { code: 'activity', message: p.is_online ? 'Online' : 'Offline', impact: activityScore },
      ]
      if (subscriptionBoost > 0) {
        reasons.push({ code: 'paid_boost', message: `Paid plan ${p.subscription_tier}`, impact: subscriptionBoost })
      }
      if (inactivityPenalty > 0) {
        reasons.push({ code: 'inactivity', message: `${p.recent_inactivity_count} ignored leads (7d)`, impact: -inactivityPenalty })
      }

      const pipelineVersion: ScoringPipelineVersion = 'smart-v3-production'

      return {
        partnerId: p.id,
        businessName: p.business_name,
        city: p.city,
        rating: p.avg_rating,
        isVerified: true,  // hard filter above
        totalReviews: p.total_reviews,
        responseTimeHours: p.response_time_hours,
        score: finalScore,
        breakdown: {
          categoryScore,
          locationScore,
          responseScore,
          ratingScore,
          activityScore,
          subscriptionBoost,
          baseScore,
        },
        distanceKm,
        estimatedResponseMinutes: p.response_time_hours
          ? Math.round(p.response_time_hours * 60)
          : 240,
        subscriptionTier: p.subscription_tier,
        // Store for round-robin tiebreaking
        _lastAssignedAt: p.last_lead_assigned_at,
        scoringResult: {
          candidateId: p.id,
          score: finalScore,
          rank: 0,
          selected: false,
          reasons,
          pipelineVersion,
        },
      }
    })
    .sort((a: ScoredPartner & { _lastAssignedAt?: string | null }, b: ScoredPartner & { _lastAssignedAt?: string | null }) => {
      // Primary: higher score first
      if (Math.abs(b.score - a.score) > 2) return b.score - a.score
      // Secondary tiebreaker: least-recently-assigned first (round-robin, Rec 4)
      const aTime = a._lastAssignedAt ? new Date(a._lastAssignedAt).getTime() : 0
      const bTime = b._lastAssignedAt ? new Date(b._lastAssignedAt).getTime() : 0
      return aTime - bTime
    })

  return { scored, fallbackSteps, candidatesTotal: partners.length, eligibleTotal: eligible.length }
}

/**
 * Craftsmen for a category near a town, for callers without a povpraševanje.
 * Same rules as matchPartnersForRequest, without logging or alerts.
 */
export async function findCraftsmen(input: {
  categoryId: string
  city: string | null
  limit?: number
}): Promise<MatchResult[]> {
  if (!input.categoryId || !input.city) return []
  const place = await resolvePlace(input.city, null)
  const { scored } = await rankCraftsmen({ categoryId: input.categoryId, place })
  return scored
    .slice(0, input.limit ?? MAX_MATCHES)
    .map(({ scoringResult: _scoringResult, _lastAssignedAt, ...match }: any, i: number) => ({ ...match, rank: i + 1 }))
}

// ─── Main export ─────────────────────────────────────────────────────────────

export async function matchPartnersForRequest(
  input: MatchingInput,
  { alertAdmins = true, log = true, geocode = true }: MatchingEffects = {}
) {
  const startTime = Date.now()

  try {
    // Check feature flag before running (Rec 5)
    const matchingEnabled = await isFeatureEnabled('matching.enabled', true)
    if (!matchingEnabled) {
      console.warn(JSON.stringify({ level: 'warn', event: 'matching_disabled_by_flag', requestId: input.requestId }))
      return { matches: [], matchingId: null, error: 'Matching is disabled via feature flag' }
    }

    const supabase = createAdminClient()

    // 1. Load request
    const { data: pov, error: povError } = await supabase
      .from('povprasevanja')
      .select('id, title, location_city, category_id, lat, lng')
      .eq('id', input.requestId)
      .single()

    if (povError || !pov) throw new Error('Povpraševanje ni bilo mogoče naložiti')

    const categoryId = input.categoryId || pov.category_id
    if (!categoryId) {
      console.warn(JSON.stringify({ level: 'warn', event: 'matching_no_category', requestId: input.requestId }))
      return { matches: [], matchingId: null, error: 'Povpraševanje nima izbrane kategorije' }
    }

    // 2. Where the job is: coordinates if we have them, else the town name
    const place = await resolvePlace(
      pov.location_city,
      toCoordinates(input.lat, input.lng) ?? toCoordinates(pov.lat, pov.lng),
      geocode
    )

    // 3. Filter and score
    const { scored, fallbackSteps, candidatesTotal, eligibleTotal } = await rankCraftsmen({
      categoryId,
      place,
      requestId: input.requestId,
    })

    if (scored.length === 0) {
      if (alertAdmins) await sendNotification({
        userId: null,
        type: 'lead_no_match',
        title: 'Ni razpoložljivih obrtnikov',
        message: `Povpraševanje "${pov.title}" (${pov.location_city ?? 'neznana lokacija'}) ni dobilo nobenega ujemanja. Potreben ročni pregled.`,
        link: `/admin/povprasevanja/${input.requestId}`,
        metadata: { povprasevanje_id: input.requestId, fallbackSteps },
      })

      console.warn(JSON.stringify({
        level: 'warn',
        event: alertAdmins ? 'matching_zero_results_admin_alert' : 'matching_zero_results',
        requestId: input.requestId,
        fallbackSteps,
        candidatesTotal,
      }))

      return { matches: [], matchingId: null, location: place.point, error: 'Ni primernih obrtnikov v dosegu', fallbackSteps }
    }

    // 6. Top MAX_MATCHES
    const topMatchesWithScoring: MatchResultInternal[] = scored
      .slice(0, MAX_MATCHES)
      .map((m: ScoredPartner, i: number) => ({
        ...m,
        rank: i + 1,
        scoringResult: { ...m.scoringResult, rank: i + 1, selected: i === 0 },
      }))

    const topMatches: MatchResult[] = topMatchesWithScoring.map(({ scoringResult: _scoringResult, _lastAssignedAt, ...match }: any) => match)

    // 7. Log
    const executionTime = Date.now() - startTime
    const { data: logData, error: logError } = !log ? { data: null, error: null } : await supabase
      .from('matching_logs' as any)
      .insert({
        request_id: input.requestId,
        top_partner_id: topMatchesWithScoring[0].partnerId,
        top_score: topMatchesWithScoring[0].score,
        top_partner_tier: topMatchesWithScoring[0].subscriptionTier,
        all_matches: topMatches,
        algorithm_version: '3.0-production',
        execution_time_ms: executionTime,
      })
      .select('id')
      .single()

    if (logError) {
      console.error('[Matching] Log error (non-fatal):', logError.message)
    }

    const scoringAudit = buildScoringAudit(topMatchesWithScoring.map((m) => m.scoringResult))

    console.log(JSON.stringify({
      level: 'info',
      event: 'matching_complete',
      requestId: input.requestId,
      topPartnerId: topMatchesWithScoring[0].partnerId,
      topScore: topMatchesWithScoring[0].score,
      tier: topMatchesWithScoring[0].subscriptionTier,
      candidatesTotal,
      eligibleTotal,
      executionMs: executionTime,
      scoringAudit,
      fallbackSteps: fallbackSteps.length > 0 ? fallbackSteps : undefined,
    }))

    return {
      matches: topMatches,
      location: place.point,
      matchingId: (logData as any)?.id || null,
      executionTimeMs: executionTime,
      scoringAudit,
      fallbackSteps: fallbackSteps.length > 0 ? fallbackSteps : undefined,
    }
  } catch (error) {
    const executionTime = Date.now() - startTime
    console.error('[Matching] Error:', error)
    return {
      matches: [],
      matchingId: null,
      error: error instanceof Error ? error.message : 'Napaka pri iskanju',
      executionTimeMs: executionTime,
    }
  }
}
