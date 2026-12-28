import 'server-only'
import { findCraftsmen } from '@/lib/agents/matching/smartMatchingAgent'
import { distanceKm, locateCity } from '@/lib/geo/slovenia'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { businessNameKey, registrationNumber } from './normalize'

/** External providers are added only below this number of matching partners. */
export const MIN_PARTNERS = 3
const MAX_RESULTS = 5
const RADIUS_KM = 25 // same as the default radius of a partner
const MAX_AGE_DAYS = 45 // an entry the register has not confirmed since then is not shown
const PAGE = 1000 // PostgREST returns no more rows than this at once

/** All that leaves the server. No contact details, and nothing that looks like a partner's profile. */
export interface ExternalProvider {
  registrationNumber: string
  businessName: string
  city: string
  distanceKm: number
  skdCode: string
  source: string
  sourceUrl: string
  checkedAt: string
}

/**
 * Businesses from the public register for a category near a town, when fewer than MIN_PARTNERS
 * partners match. Reads our own database only, never the register. Throws when that fails.
 */
export async function findExternalProviders(categoryId: string, city: string): Promise<ExternalProvider[]> {
  // An unknown town would be a paid geocoding call in the matcher, and we could not tell what is near
  const place = locateCity(city)
  if (!place) return []

  const { data: category, error: categoryError } = await supabaseAdmin
    .from('categories').select('slug').eq('id', categoryId).eq('is_active', true).maybeSingle()
  if (categoryError) throw new Error(`Categories: ${categoryError.message}`)
  if (!category) return []

  const partners = await findCraftsmen({ categoryId, city, limit: MIN_PARTNERS })
  if (partners.length >= MIN_PARTNERS) return []

  const latDelta = RADIUS_KM / 111
  const lngDelta = RADIUS_KM / 75 // a degree of longitude is 76–79 km in Slovenia
  const nearby = (from: number) => supabaseAdmin
    .from('external_providers')
    .select('registration_number, business_name, city, lat, lng, skd_code, source, source_url, checked_at')
    .contains('category_slugs', [category.slug])
    .eq('status', 'active')
    .is('suppressed_at', null)
    .gte('checked_at', new Date(Date.now() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString())
    .gte('lat', place.lat - latDelta).lte('lat', place.lat + latDelta)
    .gte('lng', place.lng - lngDelta).lte('lng', place.lng + lngDelta)
    .order('registration_number')
    .range(from, from + PAGE - 1)

  // All of them: the nearest may be on any page
  const candidates: NonNullable<Awaited<ReturnType<typeof nearby>>['data']> = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await nearby(from)
    if (error) throw new Error(`External providers: ${error.message}`)
    candidates.push(...(data ?? []))
    if ((data?.length ?? 0) < PAGE) break
  }
  if (candidates.length === 0) return []

  const registered = await registeredBusinesses()
  return candidates
    .filter((row) => !registered.numbers.has(row.registration_number) && !registered.names.has(businessNameKey(row.business_name)))
    .map((row) => ({
      registrationNumber: row.registration_number,
      businessName: row.business_name,
      city: row.city,
      distanceKm: Math.round(distanceKm(place, { lat: row.lat, lng: row.lng })),
      skdCode: row.skd_code,
      source: row.source,
      sourceUrl: row.source_url,
      checkedAt: row.checked_at,
    }))
    .filter((provider) => provider.distanceKm <= RADIUS_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, MAX_RESULTS)
}

/** Every craftsman we already have, also unverified or suspended ones: none may reappear as external. */
async function registeredBusinesses() {
  const numbers = new Set<string>()
  const names = new Set<string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin
      .from('obrtnik_profiles').select('business_name, ajpes_id').order('id').range(from, from + PAGE - 1)
    if (error) throw new Error(`Registered craftsmen: ${error.message}`)
    for (const row of data ?? []) {
      const number = registrationNumber(row.ajpes_id)
      if (number) numbers.add(number)
      const name = businessNameKey(row.business_name)
      if (name) names.add(name)
    }
    if ((data?.length ?? 0) < PAGE) return { numbers, names }
  }
}
