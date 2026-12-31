/** The client secret of a Stripe payment, wherever it appears in a text. */
const CLIENT_SECRET = /\b((?:pi|seti)_[A-Za-z0-9]+)_secret_[A-Za-z0-9]+/g

/**
 * Removes client secrets from what is sent to Sentry. Stripe puts one in the return address
 * after 3-D Secure, and Sentry records addresses.
 */
export function withoutPaymentSecrets<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === 'string') return value.replace(CLIENT_SECRET, '$1_secret_[removed]') as T
  if (!value || typeof value !== 'object' || seen.has(value)) return value
  seen.add(value)
  for (const [key, inner] of Object.entries(value)) {
    const clean = withoutPaymentSecrets(inner, seen)
    if (clean !== inner) (value as Record<string, unknown>)[key] = clean
  }
  return value
}
