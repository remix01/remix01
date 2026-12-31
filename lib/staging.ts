/**
 * Address of the staging site, or null anywhere else. Staging is a production build on a vercel.app
 * address, so a few production-only rules must accept it. APP_ENV=staging must never be set in production.
 */
export function stagingUrl(): URL | null {
  if (process.env.APP_ENV !== 'staging' || !process.env.NEXT_PUBLIC_APP_URL) return null
  return new URL(process.env.NEXT_PUBLIC_APP_URL)
}
