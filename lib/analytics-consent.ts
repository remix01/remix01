// The visitor's answer to the cookie banner. Analytics and session recording start only
// once it is "accepted"; without an answer they stay off.

const COOKIE_NAME = 'liftgo-cookie-consent'
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365
const CONSENT_EVENT = 'liftgo:analytics-consent'
const SETTINGS_EVENT = 'liftgo:cookie-settings'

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

/**
 * Calls `apply` with the current answer, and again each time it changes. No answer counts as
 * "not allowed". Returns a function that stops following.
 */
export function followAnalyticsConsent(apply: (allowed: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {}

  const listener = (event: Event) =>
    apply((event as CustomEvent<AnalyticsConsent>).detail === 'accepted')
  window.addEventListener(CONSENT_EVENT, listener)
  apply(getAnalyticsConsent() === 'accepted')
  return () => window.removeEventListener(CONSENT_EVENT, listener)
}

/** Asks the cookie banner to open again, so the visitor can change the answer. */
export function openCookieSettings(): void {
  window.dispatchEvent(new Event(SETTINGS_EVENT))
}

export function onOpenCookieSettings(open: () => void): () => void {
  window.addEventListener(SETTINGS_EVENT, open)
  return () => window.removeEventListener(SETTINGS_EVENT, open)
}

const isAnalyticsKey = (key: string) => key.startsWith('ph_') || key === 'sentryReplaySession'

/** Removes identifiers left by PostHog, session replay and Google Analytics. */
export function clearAnalyticsStorage(): void {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[name]
      Object.keys(storage).filter(isAnalyticsKey).forEach((key) => storage.removeItem(key))
    } catch {
      // Storage is blocked in this browser, so nothing was stored either.
    }
  }

  // Cookies may sit on the parent domain. PostHog uses one when localStorage is blocked.
  const host = window.location.hostname
  const domains = ['', `; domain=${host}`, `; domain=${host.split('.').slice(-2).join('.')}`]
  document.cookie
    .split('; ')
    .map((row) => row.split('=')[0])
    .filter((name) => /^(_ga(_|$)|ph_)/.test(name))
    .forEach((name) => {
      domains.forEach((domain) => {
        document.cookie = `${name}=; path=/; max-age=0${domain}`
      })
    })
}
