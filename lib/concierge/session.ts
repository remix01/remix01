/** Memory of one conversation with the concierge: a row in concierge_sessions, found by a cookie. */
import 'server-only'

import { randomUUID } from 'crypto'
import type { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { SUPPORTED_CONCIERGE_LANGUAGES, type ConciergeLanguage } from '@/lib/ai/concierge-types'
import { CONCIERGE_SLOTS, ConciergeSlotsSchema } from '@/lib/ai/structured-output'
import { supabaseAdmin } from '@/lib/supabase-admin'

export const SESSION_COOKIE = 'liftgo_concierge_session'
const SESSION_TTL_MS = 24 * 60 * 60 * 1000

const stateSchema = z.object({
  slots: ConciergeSlotsSchema.catch({}).default({}),
  /** Detail that the last reply asked for */
  asked: z.enum(CONCIERGE_SLOTS).nullable().catch(null).default(null),
  /** Category for which the reply already said that there are not enough craftsmen */
  warned: z.string().nullable().catch(null).default(null),
  language: z.enum(SUPPORTED_CONCIERGE_LANGUAGES as [ConciergeLanguage, ...ConciergeLanguage[]]).optional().catch(undefined),
  last_intent: z.string().nullable().catch(null).default(null),
  turn_count: z.number().int().catch(0).default(0),
  last_reply_id: z.string().nullable().catch(null).default(null),
})
export type ConciergeState = z.infer<typeof stateSchema>

export interface ConciergeSession {
  id: string
  userId: string | null
  expiresAt: Date
  state: ConciergeState
  isNew: boolean
}

const newSession = (userId: string | null): ConciergeSession => ({
  id: randomUUID(),
  userId,
  expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  state: stateSchema.parse({}),
  isNew: true,
})

/**
 * The session of the cookie, or a new one that is not saved yet. A guest session
 * goes with the visitor when they sign in. After signing out, or with another
 * account, a new one starts: on a shared device nobody sees somebody else's details.
 */
export async function loadSession(req: NextRequest, userId: string | null): Promise<ConciergeSession> {
  const id = req.cookies.get(SESSION_COOKIE)?.value
  if (!id || !z.string().uuid().safeParse(id).success) return newSession(userId)

  const { data, error } = await supabaseAdmin
    .from('concierge_sessions')
    .select('user_id, state, expires_at')
    .eq('session_id', id)
    .maybeSingle()
  if (error) console.error('[concierge/session] Not loaded:', error.message)
  if (!data) return newSession(userId)

  const expiresAt = new Date(data.expires_at)
  if (expiresAt.getTime() <= Date.now()) {
    const { error: deleteError } = await supabaseAdmin.from('concierge_sessions').delete().eq('session_id', id)
    if (deleteError) console.error('[concierge/session] Not deleted:', deleteError.message)
    return newSession(userId)
  }
  if (data.user_id && data.user_id !== userId) return newSession(userId)

  const state = stateSchema.safeParse(data.state)
  return { id, userId, expiresAt, state: state.success ? state.data : stateSchema.parse({}), isNew: false }
}

/** False when it could not be saved. The conversation then goes on without memory. */
export async function saveSession(session: ConciergeSession): Promise<boolean> {
  const { error } = await supabaseAdmin.from('concierge_sessions').upsert(
    {
      session_id: session.id,
      user_id: session.userId,
      state: session.state,
      updated_at: new Date().toISOString(),
      expires_at: session.expiresAt.toISOString(),
    },
    { onConflict: 'session_id' }
  )
  if (error) console.error('[concierge/session] Not saved:', error.message)
  return !error
}

export function setSessionCookie(res: NextResponse, session: ConciergeSession) {
  res.cookies.set(SESSION_COOKIE, session.id, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production', // Safari refuses Secure cookies on http://localhost
    path: '/',
    expires: session.expiresAt,
  })
}

/** For the daily job. Sessions that are still valid stay. */
export async function deleteExpiredSessions(now = new Date()): Promise<number> {
  const { error, count } = await supabaseAdmin
    .from('concierge_sessions')
    .delete({ count: 'exact' })
    .lt('expires_at', now.toISOString())
  if (error) throw new Error(error.message)
  return count ?? 0
}
