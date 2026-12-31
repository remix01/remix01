/**
 * HTTP-level Idempotency Guard for mutation endpoints.
 *
 * Clients send `Idempotency-Key: <uuid>` on POST/PUT/PATCH requests.
 * On the first call the handler runs normally and its JSON response is
 * cached in `idempotency_keys`.  Subsequent calls with the same key
 * return the cached response without re-executing the handler.
 *
 * Keys are scoped to method + path + verified caller + body, so the same raw
 * key never replays the response of another endpoint, user or request.
 *
 * Keys expire after 24 hours.
 *
 * Usage:
 *   export const POST = withIdempotency(async (req) => { ... })
 */

import { createHash } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'

const IDEMPOTENCY_HEADER = 'idempotency-key'
const KEY_TTL_MS = 24 * 60 * 60 * 1000

type RouteHandler = (req: NextRequest, ctx?: any) => Promise<NextResponse | Response>

export interface IdempotencyOptions {
  required?: boolean
}

/**
 * Who is asking. A signed-in user is known from the session, a caller with a token from the
 * token. Null means that nobody can be told apart: such responses are never stored.
 */
async function callerOf(req: NextRequest): Promise<string | null> {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (user) return `user:${user.id}`
  const authorization = req.headers.get('authorization')
  return authorization && `token:${sha256(authorization)}`
}

const sha256 = (input: string) => createHash('sha256').update(input).digest('hex')

export function withIdempotency(
  handler: RouteHandler,
  options: IdempotencyOptions = {},
): RouteHandler {
  return async (req: NextRequest, ctx?: any) => {
    const rawKey = req.headers.get(IDEMPOTENCY_HEADER)

    if (!rawKey) {
      if (options.required) {
        return NextResponse.json(
          { error: 'Idempotency-Key header is required for this endpoint' },
          { status: 400 },
        )
      }
      return handler(req, ctx)
    }

    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(rawKey)) {
      return NextResponse.json(
        { error: 'Invalid Idempotency-Key format (8-128 alphanumeric chars, dashes, underscores)' },
        { status: 400 },
      )
    }

    // Everyone with a cookie session used to share one key, and got each other's responses
    const caller = await callerOf(req)
    if (!caller) return handler(req, ctx)
    const key = [req.method, req.nextUrl.pathname, caller, sha256(await req.clone().text()), rawKey].join(':')

    const cached = await getCachedResponse(key)
    if (cached) {
      return NextResponse.json(cached.response_body, {
        status: cached.response_status,
        headers: { 'Idempotency-Replayed': 'true' },
      })
    }

    const lockResult = await acquireLock(key)
    if (lockResult === 'duplicate') {
      return NextResponse.json(
        { error: 'A request with this Idempotency-Key is already in progress' },
        { status: 409 },
      )
    }
    if (lockResult === 'error') {
      // Fail closed: reject the request rather than silently disabling deduplication
      return NextResponse.json(
        { error: 'Idempotency service unavailable. Please retry.' },
        { status: 503 },
      )
    }

    try {
      const response = await handler(req, ctx)

      // A server error is not a result. Storing it would replay the failure for
      // 24 hours; without it the client can retry with the same key.
      if (response.status >= 500) {
        await releaseLock(key)
        return response
      }

      const clonedResponse = response.clone()

      let responseBody: unknown
      try {
        responseBody = await clonedResponse.json()
      } catch {
        responseBody = { _raw: true }
      }

      await cacheResponse(key, response.status, responseBody)

      return response
    } catch (err) {
      await releaseLock(key)
      throw err
    }
  }
}

async function getCachedResponse(key: string): Promise<{
  response_status: number
  response_body: unknown
} | null> {
  const { data, error } = await supabaseAdmin
    .from('idempotency_keys')
    .select('response_status, response_body, created_at')
    .eq('key', key)
    .eq('status', 'completed')
    .maybeSingle()

  if (error || !data) return null

  const createdAt = new Date(data.created_at ?? 0).getTime()
  if (Date.now() - createdAt > KEY_TTL_MS) {
    await supabaseAdmin.from('idempotency_keys').delete().eq('key', key)
    return null
  }

  return {
    response_status: data.response_status ?? 200,
    response_body: data.response_body,
  }
}

async function acquireLock(key: string): Promise<'ok' | 'duplicate' | 'error'> {
  const { error } = await supabaseAdmin.from('idempotency_keys').insert({
    key,
    status: 'processing',
    created_at: new Date().toISOString(),
  })

  if (error) {
    if (error.code === '23505') {
      return (await takeOverStaleLock(key)) ? 'ok' : 'duplicate'
    }
    console.error('[Idempotency] Lock acquisition failed — rejecting request:', error.message)
    return 'error'
  }

  return 'ok'
}

/**
 * A crashed or timed-out function never releases its lock. Longer than any
 * route's maxDuration, so a request that is still running keeps it.
 */
const STALE_LOCK_MS = 10 * 60 * 1000

async function takeOverStaleLock(key: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('idempotency_keys')
    .update({ created_at: new Date().toISOString() })
    .eq('key', key)
    .eq('status', 'processing')
    .lt('created_at', new Date(Date.now() - STALE_LOCK_MS).toISOString())
    .select('key')

  return !error && (data?.length ?? 0) > 0
}

async function cacheResponse(
  key: string,
  status: number,
  body: unknown,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from('idempotency_keys')
    .update({
      status: 'completed',
      response_status: status,
      response_body: body as unknown as import('@/types/supabase').Json,
      completed_at: new Date().toISOString(),
    })
    .eq('key', key)

  if (error) {
    console.error('[Idempotency] Cache error:', error.message)
  }
}

async function releaseLock(key: string): Promise<void> {
  await supabaseAdmin.from('idempotency_keys').delete().eq('key', key)
}
