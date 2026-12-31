import { NextRequest, NextResponse } from 'next/server'
import { SECURITY_MESSAGES } from '@/lib/security/access'
import { stagingUrl } from '@/lib/staging'

const ALLOWED_ORIGINS = new Set(
  process.env.NODE_ENV === 'production'
    ? ['https://liftgo.net', 'https://www.liftgo.net']
    : ['http://localhost:3000', 'http://127.0.0.1:3000', 'https://liftgo.net']
)
const staging = stagingUrl()
if (staging) ALLOWED_ORIGINS.add(staging.origin)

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
