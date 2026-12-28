import { NextRequest, NextResponse } from 'next/server'
import { SECURITY_MESSAGES } from '@/lib/security/access'

const ALLOWED_ORIGINS = new Set(
  process.env.NODE_ENV === 'production'
    ? ['https://liftgo.net', 'https://www.liftgo.net']
    : ['http://localhost:3000', 'http://127.0.0.1:3000', 'https://liftgo.net']
)
// Staging is a production build too. Its variable must never be set in production.
if (process.env.APP_ENV === 'staging' && process.env.NEXT_PUBLIC_APP_URL) {
  ALLOWED_ORIGINS.add(new URL(process.env.NEXT_PUBLIC_APP_URL).origin)
}

// Routes with their own request signing — skip CSRF for these
const CSRF_EXEMPT_PREFIXES = [
  '/api/webhooks/',
  '/api/jobs/process',
  '/api/cron/',
  '/api/slack',
]

export function isCsrfExempt(pathname: string): boolean {
  return CSRF_EXEMPT_PREFIXES.some(prefix => pathname.startsWith(prefix))
}

export function validateCsrfOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin')

  // Requests without Origin (e.g. server-to-server) are allowed only for exempt routes
  if (!origin) return false

  try {
    const { origin: parsedOrigin } = new URL(origin)
    return ALLOWED_ORIGINS.has(parsedOrigin)
  } catch {
    return false
  }
}

export function csrfForbidden(): NextResponse {
  return NextResponse.json(
    { error: SECURITY_MESSAGES.csrf, code: 'CSRF_INVALID' },
    { status: 403 }
  )
}
