import { NextRequest, NextResponse } from 'next/server'
import { GUEST_CLAIM_PATH, GUEST_LINK_COOKIE, readGuestToken } from '@/lib/guest-inquiry/link'

/**
 * GET /api/v1/guest-inquiry?t=… — opened from the offer email. Moves the token from the address
 * into a cookie that scripts cannot read, so that it reaches neither analytics nor the referrer.
 * It changes nothing: mail scanners open links too.
 */
export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('t')
  const response = NextResponse.redirect(new URL(GUEST_CLAIM_PATH, request.url), 303)
  response.headers.set('Cache-Control', 'no-store')
  response.headers.set('Referrer-Policy', 'no-referrer')

  const valid = readGuestToken(token)
  response.cookies.set(GUEST_LINK_COOKIE, valid ? token! : '', {
    httpOnly: true,
    secure: request.nextUrl.protocol === 'https:',
    sameSite: 'lax',
    path: GUEST_CLAIM_PATH,
    maxAge: valid ? 24 * 60 * 60 : 0,
  })
  return response
}
