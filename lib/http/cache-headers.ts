import { SLOVENIAN_CITIES } from '../seo/locations'

/**
 * Cache-Control for next.config.ts. Everything that can depend on who asks is
 * private; only pages that are the same for everybody are listed as public.
 * A route may still send its own Cache-Control, which wins over these rules
 * (see app/api/masters). Do not send CDN-Cache-Control or Vercel-CDN-Cache-Control:
 * the CDN would follow them instead of Cache-Control.
 */
export const PRIVATE_NO_STORE = 'private, no-store'

/** Pages that show personal data or react to the session (first part of the path). */
export const PRIVATE_SECTIONS = [
  'admin', 'auth', 'dashboard', 'jobs', 'moj-dom', 'mojster', 'narocnik', 'narocnina', 'novo-povprasevanje', 'obrtnik', 'obvestila',
  'podaljsanje-povprasevanja',
  'ocena', 'partner-auth', 'partner-dashboard', 'ponudbe', 'posodobi-geslo', 'povprasevanja', 'pozabljeno-geslo',
  'prevzem-povprasevanja', 'prijava', 'profil', 'protected', 'registracija', 'registracija-mojster', 'sporocila',
]

/** Other first parts that are not a category. Next.js decides about their caching. */
export const OTHER_SECTIONS = [
  '_next', 'about', 'api', 'blog', 'cenik', 'contact', 'de', 'dela', 'e-kljuc', 'faq', 'fonts', 'hr', 'hvala', 'icons',
  'images', 'iskanje', 'kako-deluje', 'masters', 'mojstri', 'obrtniki', 'orodja', 'pogoji',
  'politika-zasebnosti', 'povprasevanje', 'privacy', 'sandbox', 'search', 'sentry-example-page', 'terms', 'test',
  'za-obrtnike',
]

const notCategory = [...PRIVATE_SECTIONS, ...OTHER_SECTIONS].join('|')
const cities = SLOVENIAN_CITIES.map((city) => city.slug).join('|')
const cacheControl = (value: string) => [{ key: 'Cache-Control', value }]

export const CACHE_HEADER_RULES = [
  {
    // The public directory: a category in a city that we have a page for
    source: `/:category((?!(?:${notCategory})/)[^/.]+)/:city(${cities})`,
    headers: cacheControl('public, max-age=60, stale-while-revalidate=120'),
  },
  { source: '/api/:path*', headers: cacheControl(PRIVATE_NO_STORE) },
  { source: `/:section(${PRIVATE_SECTIONS.join('|')})/:path*`, headers: cacheControl(PRIVATE_NO_STORE) },
]
