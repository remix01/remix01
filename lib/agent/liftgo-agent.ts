import { supabaseAdmin } from '@/lib/supabase-admin'
import { matchPartnersForRequest, type MatchResult as PartnerMatch } from '@/lib/agents/matching/smartMatchingAgent'
import { getPricingForCategory } from './skills/pricing-rules'

export interface MatchResult {
  obrtnikId: string
  /** Misspelt, still read by AgentMatchResults and saved agent_matches rows */
  obrtknikId: string
  businessName: string
  score: number
  reasons: string[]
  estimatedPrice?: string
  avgRating: number
  locationCity: string
  distanceKm: number
  isVerified: boolean
  categoryMatch: boolean
}

export interface MatchingResponse {
  topMatches: MatchResult[]
  reasoning: string
  error?: string
}

export async function getAgentPricingEstimate(params: {
  categorySlug: string
  urgency: string
  isWeekend: boolean
}): Promise<{
  estimate: string
  notes: string
}> {
  try {
    const pricing = getPricingForCategory(params.categorySlug)
    let minPrice = pricing.minHourly
    let maxPrice = pricing.maxHourly

    // Apply weekend surcharge
    if (params.isWeekend) {
      minPrice = pricing.withWeekendSurcharge.min
      maxPrice = pricing.withWeekendSurcharge.max
    }

    // Apply urgent surcharge (on top of weekend if applicable)
    if (params.urgency === 'nujno') {
      const urgentMin = Math.round(minPrice * 1.15)
      const urgentMax = Math.round(maxPrice * 1.15)
      minPrice = urgentMin
      maxPrice = urgentMax
    }

    return {
      estimate: `${minPrice}-${maxPrice} EUR/uro`,
      notes: `Ocena AI agenta${params.isWeekend ? ' (vikend)' : ''}${params.urgency === 'nujno' ? ' (nujno)' : ''} — dejanska cena se lahko razlikuje`,
    }
  } catch (error) {
    return {
      estimate: '25-60 EUR/uro',
      notes: 'Splošna ocena — dejanska cena se lahko razlikuje',
    }
  }
}

/**
 * Recommended craftsmen for a povpraševanje. The caller must check that the
 * user owns it. Selection and order come from the shared matcher; there is no
 * separate AI ranking that could contradict it.
 */
export async function matchObrtnikiForPovprasevanje(
  povprasevanjeId: string
): Promise<MatchingResponse> {
  const { data: povprasevanje, error } = await supabaseAdmin
    .from('povprasevanja')
    .select('location_city, urgency, category:categories(slug)')
    .eq('id', povprasevanjeId)
    .maybeSingle()

  if (error || !povprasevanje) {
    return { topMatches: [], reasoning: '', error: 'Povpraševanja ni bilo mogoče naložiti' }
  }

  const result = await matchPartnersForRequest({ requestId: povprasevanjeId })

  if (!result.matches.length) {
    // `location` is set when the search ran and simply found nobody
    return 'location' in result
      ? { topMatches: [], reasoning: 'Za to kategorijo in lokacijo trenutno ni razpoložljivih mojstrov.' }
      : { topMatches: [], reasoning: '', error: result.error ?? 'Napaka pri iskanju mojstrov' }
  }

  const pricing = await getAgentPricingEstimate({
    categorySlug: (povprasevanje.category as { slug?: string } | null)?.slug || 'default',
    urgency: povprasevanje.urgency ?? 'normalno',
    isWeekend: [0, 6].includes(new Date().getDay()),
  })

  return {
    topMatches: result.matches.slice(0, 3).map((match) => ({
      obrtnikId: match.partnerId,
      obrtknikId: match.partnerId,
      businessName: match.businessName,
      score: Math.min(100, Math.round(match.score)),
      reasons: matchReasons(match),
      estimatedPrice: pricing.estimate,
      avgRating: match.rating,
      locationCity: match.city ?? '',
      distanceKm: match.distanceKm,
      isVerified: match.isVerified,
      categoryMatch: true,
    })),
    reasoning: `Mojstri so izbrani po kategoriji, oddaljenosti od kraja ${povprasevanje.location_city}, oceni in odzivnosti.`,
  }
}

function matchReasons(match: PartnerMatch): string[] {
  const reasons = ['Dela v izbrani kategoriji']
  reasons.push(match.distanceKm < 5 ? 'Je v vašem kraju' : `Oddaljen približno ${Math.round(match.distanceKm)} km`)
  if (match.rating >= 4) reasons.push(`Ocena strank ${match.rating.toFixed(1)}/5`)
  if (match.breakdown.responseScore >= 15) reasons.push('Hitro odgovarja')
  return reasons
}
