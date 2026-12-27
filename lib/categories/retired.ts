// Relative import: next.config.ts loads this file too.
import { slugify } from '../utils/slugify'

/**
 * Duplicate categories that were switched off (is_active = false), and the category
 * that replaced each one. Keep in step with the migration *_merge_duplicate_categories.
 */
export const RETIRED_CATEGORIES: Record<string, string> = {
  streha: 'stresna-dela',
  selitve: 'selitev',
  ogrevanje: 'ogrevanje-klima',
  klimatizacija: 'ogrevanje-klima',
}

/**
 * Slug of the category that replaced a retired one, or null when it is not retired.
 * Accepts a name or a slug. Whoever creates categories must ask here first: a retired
 * name is still taken in the database, so creating it again fails.
 */
export function replacementCategorySlug(nameOrSlug: string): string | null {
  const slug = slugify(nameOrSlug)
  return Object.hasOwn(RETIRED_CATEGORIES, slug) ? RETIRED_CATEGORIES[slug] : null
}

/** The category page and every page below it. */
export const retiredCategoryRedirects = Object.entries(RETIRED_CATEGORIES).map(([from, to]) => ({
  source: `/${from}/:path*`,
  destination: `/${to}/:path*`,
  statusCode: 301 as const,
}))
