import { NextRequest, NextResponse } from 'next/server'
import { readGuestToken } from '@/lib/guest-inquiry/link'
import { EXTENSION_COOKIE, EXTENSION_PATH } from '@/lib/inquiry-expiry'

/**
 * GET /api/v1/inquiry-extension?t=… — opened from the notice. Like /api/v1/guest-inquiry it moves
 * the token into a cookie and changes nothing: mail scanners open links too.
 */
export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('t')
  const response = NextResponse.redirect(new URL(EXTENSION_PATH, request.url), 303)
  response.headers.set('Cache-Control', 'no-store')
  response.headers.set('Referrer-Policy', 'no-referrer')

  const valid = readGuestToken(token)
  response.cookies.set(EXTENSION_COOKIE, valid ? token! : '', {
    httpOnly: true,
    secure: request.nextUrl.protocol === 'https:',
    sameSite: 'lax',
    path: EXTENSION_PATH,
    maxAge: valid ? 24 * 60 * 60 : 0,
  })
  return response
}
