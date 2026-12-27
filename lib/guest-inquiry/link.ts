import 'server-only'
import { createHmac, timingSafeEqual } from 'crypto'

/** The link in the offer email. It opens one inquiry, and only while its email stays the same. */
export const GUEST_LINK_DAYS = 30
export const GUEST_LINK_COOKIE = 'liftgo-guest-inquiry'
export const GUEST_CLAIM_PATH = '/prevzem-povprasevanja'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export const normalizeEmail = (email: string) => email.trim().toLowerCase()

function sign(inquiryId: string, expiresAt: number, email: string): Buffer {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error('[guest-link] SUPABASE_SERVICE_ROLE_KEY is not set')
  return createHmac('sha256', key).update(`guest-inquiry-link:v1:${inquiryId}:${expiresAt}:${normalizeEmail(email)}`).digest()
}

export function createGuestToken(inquiryId: string, email: string, issuedAt: Date): string {
  const expiresAt = Math.floor(issuedAt.getTime() / 1000) + GUEST_LINK_DAYS * 24 * 60 * 60
  return `${inquiryId}.${expiresAt}.${sign(inquiryId, expiresAt, email).toString('base64url')}`
}

/** What the token claims to be. Not proof of anything until `isGuestTokenValid` confirms it. */
export function readGuestToken(token: string | null | undefined): { inquiryId: string; expiresAt: number; signature: string } | null {
  const [inquiryId, expires, signature, ...rest] = (token ?? '').split('.')
  if (rest.length || !signature || !UUID.test(inquiryId) || !/^\d{1,12}$/.test(expires)) return null
  const expiresAt = Number(expires)
  return expiresAt * 1000 > Date.now() ? { inquiryId, expiresAt, signature } : null
}

export function isGuestTokenValid(token: NonNullable<ReturnType<typeof readGuestToken>>, email: string): boolean {
  const expected = sign(token.inquiryId, token.expiresAt, email)
  const actual = Buffer.from(token.signature, 'base64url')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
