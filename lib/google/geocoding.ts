import { env, hasGoogleMaps } from '@/lib/env'
import { distanceKm, knownTown, namesForeignCountry, toCoordinates } from '@/lib/geo/slovenia'

// The customer waits for this while submitting an inquiry
const TIMEOUT_MS = 3000
/** Results further apart than this are different places of the same name. */
const SAME_PLACE_KM = 10

export type GeocodeResult = {
  formattedAddress: string
  city: string | null
  region: string | null
  country: string | null
  lat: number | null
  lng: number | null
  placeId: string | null
}

function findAddressComponent(components: any[], type: string): string | null {
  const found = components.find((c) => Array.isArray(c?.types) && c.types.includes(type))
  return found?.long_name ?? null
}

/** Only the reason: neither the address nor the key may reach the logs. */
const warn = (reason: string, detail?: string) =>
  console.warn(JSON.stringify({ level: 'warn', event: 'geocoding_failed', reason, detail }))

/**
 * A place in Slovenia. Towns we know are answered without a call; the rest costs one Google request.
 * Null when the place is unknown, abroad or ambiguous, or Google does not answer: callers then keep
 * the typed text. Results may not be stored longer than 30 days (Google Maps Platform EEA terms).
 */
export async function geocodeLocation(input: string): Promise<GeocodeResult | null> {
  const query = input.trim()
  // Google is asked for Slovenia only and could turn "Jesenice, Češka" into our Jesenice
  if (!query || !hasGoogleMaps() || namesForeignCountry(query)) return null

  const town = knownTown(query)
  if (town) {
    return { formattedAddress: query, city: town.name, region: null, country: 'Slovenija', ...town.point, placeId: null }
  }

  try {
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json')
    url.searchParams.set('address', query)
    url.searchParams.set('key', env.GOOGLE_MAPS_API_KEY)
    url.searchParams.set('components', 'country:SI')
    url.searchParams.set('region', 'si')
    url.searchParams.set('language', 'sl')

    const response = await fetch(url.toString(), { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) {
      warn(`HTTP ${response.status}`)
      return null
    }

    const data = await response.json()
    if (data?.status === 'ZERO_RESULTS') return null
    if (data?.status !== 'OK' || !Array.isArray(data?.results)) {
      // REQUEST_DENIED: wrong key restriction or API not enabled. OVER_QUERY_LIMIT: quota or billing.
      // Google's message says which one it is; it does not name the address.
      const message = typeof data?.error_message === 'string' ? data.error_message : undefined
      warn(String(data?.status ?? 'invalid answer'), message?.replaceAll(env.GOOGLE_MAPS_API_KEY, '***').slice(0, 200))
      return null
    }

    // For a place it does not know Google may answer with the whole country
    const places = data.results.filter(
      (r: any) =>
        !r?.types?.includes('country') &&
        r?.address_components?.some((c: any) => c?.types?.includes('country') && c.short_name === 'SI')
    )
    const first = places[0]
    if (!first) return null

    const pointOf = (r: any) => toCoordinates(r?.geometry?.location?.lat, r?.geometry?.location?.lng)
    const point = pointOf(first)
    const ambiguous = places.some((r: any) => {
      const other = pointOf(r)
      return point && other && distanceKm(point, other) > SAME_PLACE_KM
    })
    if (ambiguous) return null

    const components = first.address_components
    return {
      formattedAddress: first.formatted_address ?? query,
      city:
        findAddressComponent(components, 'locality') ??
        findAddressComponent(components, 'postal_town') ??
        findAddressComponent(components, 'administrative_area_level_2'),
      region: findAddressComponent(components, 'administrative_area_level_1'),
      country: findAddressComponent(components, 'country'),
      lat: point?.lat ?? null,
      lng: point?.lng ?? null,
      placeId: first.place_id ?? null,
    }
  } catch (error) {
    warn(String((error as Error | undefined)?.name ?? 'unknown')) // the name only: a message may hold the URL
    return null
  }
}
