import { supabaseAdmin } from '@/lib/supabase-admin'
import { isValidReferralCode } from './generateCode'

export const REFERRAL_POINTS = 100
const SUBMIT_WINDOW_DAYS = 30

export type ReferralRefusal = 'not_craftsman' | 'too_late' | 'invalid_code' | 'already_referred'

export type ReferralOutcome =
  | { ok: false; reason: ReferralRefusal }
  | { ok: true; referrerId: string; referrerPoints: number }

/**
 * Records who referred the craftsman and gives the referrer points.
 *
 * The points are in the referral row itself, and the database allows one row per referred person. So
 * one insert either saves both or nothing, and of several simultaneous requests only one succeeds.
 * Throws when the database cannot be read or written.
 */
export async function submitReferral(referredId: string, code: string): Promise<ReferralOutcome> {
  const referred = await craftsman(referredId)
  if (!referred) return { ok: false, reason: 'not_craftsman' }

  const joined = new Date(referred.created_at).getTime()
  if (Date.now() - joined > SUBMIT_WINDOW_DAYS * 24 * 60 * 60 * 1000) return { ok: false, reason: 'too_late' }

  const referrer = await referrerByCode(code)
  // The referrer must have joined first. This also stops two craftsmen from referring each other.
  if (!referrer || referrer.id === referredId || new Date(referrer.created_at).getTime() >= joined) {
    return { ok: false, reason: 'invalid_code' }
  }

  // Settled in points, so the credit for the first completed job is not paid on top of them
  const { error } = await supabaseAdmin.from('referrals').insert({
    referrer_id: referrer.id,
    referred_id: referredId,
    points_awarded: REFERRAL_POINTS,
    reward_granted: true,
    status: 'completed',
    completed_at: new Date().toISOString(),
  })
  if (error?.code === '23505') return { ok: false, reason: 'already_referred' }
  if (error) throw new Error(`referrals: ${error.message}`)

  return { ok: true, referrerId: referrer.id, referrerPoints: await pointsOf(referrer.id) }
}

async function craftsman(id: string) {
  const { data, error } = await supabaseAdmin
    .from('obrtnik_profiles').select('id, created_at').eq('id', id).maybeSingle()
  if (error) throw new Error(`obrtnik_profiles: ${error.message}`)
  return data
}

async function referrerByCode(code: string) {
  if (!isValidReferralCode(code)) return null
  const { data, error } = await supabaseAdmin
    .from('profiles').select('id').eq('referral_code', code).maybeSingle()
  if (error) throw new Error(`profiles: ${error.message}`)
  return data ? craftsman(data.id) : null
}

async function pointsOf(referrerId: string): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from('referrals').select('points_awarded').eq('referrer_id', referrerId)
  // The referral is saved by now, so a failed sum must not look like a failed request
  if (error) console.error('[referral-submit] Points could not be summed:', error.message)
  return data?.reduce((sum, row) => sum + row.points_awarded, 0) ?? REFERRAL_POINTS
}
