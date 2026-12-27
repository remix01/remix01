// The visitor's answer to the cookie banner. Analytics and session recording start only
// once it is "accepted"; without an answer they stay off.

const COOKIE_NAME = 'liftgo-cookie-consent'
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365
const CONSENT_EVENT = 'liftgo:analytics-consent'

export type AnalyticsConsent = 'accepted' | 'declined'

export function getAnalyticsConsent(): AnalyticsConsent | null {
  if (typeof document === 'undefined') return null

  const value = document.cookie
    .split('; ')
    .find((row) => row.startsWith(`${COOKIE_NAME}=`))
    ?.slice(COOKIE_NAME.length + 1)

  return value === 'accepted' || value === 'declined' ? value : null
}

export function saveAnalyticsConsent(value: AnalyticsConsent): void {
  // Secure: piškotek se pošilja samo prek HTTPS
  document.cookie = `${COOKIE_NAME}=${value}; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax; Secure`
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: value }))
}

/**
 * Runs `start` once: now if the visitor has already accepted, otherwise when they do.
 * Returns a function that stops waiting.
 */
export function onAnalyticsConsent(start: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  if (getAnalyticsConsent() === 'accepted') {
    start()
    return () => {}
  }

  const stop = () => window.removeEventListener(CONSENT_EVENT, listener)
  const listener = (event: Event) => {
    if ((event as CustomEvent<AnalyticsConsent>).detail !== 'accepted') return
    stop()
    start()
  }
  window.addEventListener(CONSENT_EVENT, listener)
  return stop
}
