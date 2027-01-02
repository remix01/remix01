import { createHash } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * Idempotency-Key for the routes that open a payment. Call it after the sign-in check.
 *
 * withIdempotency is not suitable there: it answers before the caller is known, treats
 * everybody with a cookie session as the same caller, and stores the response, which
 * holds the client secret of the payment. Here the key belongs to one verified user and
 * one request, and only a hash is stored. A repeat runs again: paymentService returns the
 * open payment, so it cannot create a second one.
 *
 * Returns the refusal, or null when the request may continue.
 */
export async function refuseForeignKey(req: NextRequest, userId: string, request: unknown): Promise<NextResponse | null> {
  const rawKey = req.headers.get('idempotency-key')
  if (!rawKey) return null
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(rawKey)) return refusal('Neveljaven Idempotency-Key.', 400)

  const key = `${req.method}:${req.nextUrl.pathname}:user:${userId}:${rawKey}`
  const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex')
  const now = new Date().toISOString()

  const { error } = await supabaseAdmin.from('idempotency_keys').insert({
    key,
    status: 'completed',
    response_body: { requestHash },
    created_at: now,
    completed_at: now,
  })
  if (!error) return null

  if (error.code === '23505') {
    const { data } = await supabaseAdmin.from('idempotency_keys').select('response_body').eq('key', key).maybeSingle()
    if (data) {
      return (data.response_body as { requestHash?: string } | null)?.requestHash === requestHash
        ? null
        : refusal('Ta Idempotency-Key je bil uporabljen za drugo zahtevo.', 422)
    }
  }
  console.error('[Idempotency] Checkout key not recorded:', error.message)
  return refusal('Plačila trenutno ni mogoče začeti. Poskusite znova.', 503)
}

const refusal = (error: string, status: number) => NextResponse.json({ ok: false, success: false, error }, { status })
