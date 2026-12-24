import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { backfillCommissions, releaseEscrow, resumeSettlement, secureFunds } from '@/lib/services/escrowSettlement'
import { reconcilePayments } from '@/lib/services/paymentReconciliationService'

export const maxDuration = 60

// Card authorisations expire after about 7 days; leave room for a missed run
const SECURE_FUNDS_AFTER_DAYS = 5

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

/**
 * Daily care for escrow payments:
 *  1. finish settlements that were interrupted
 *  2. bring payments with a lost webhook in line with Stripe
 *  3. collect authorisations that are about to expire
 *  4. pay the craftsmen whose term for complaints is over
 * Every row is handled on its own: one failure does not stop the others.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const errors: { step: string; id?: string; error: string }[] = []
  const attempt = async <T>(step: string, id: string | undefined, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn()
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      console.error(`[CRON ESCROW] ${step} failed`, { id, error })
      errors.push({ step, id, error })
    }
  }
  const ids = async (step: string, query: PromiseLike<{ data: { id: string }[] | null; error: { message: string } | null }>) =>
    (await attempt(step, undefined, async () => {
      const { data, error } = await query
      if (error) throw new Error(error.message)
      return (data ?? []).map((row) => row.id)
    })) ?? []

  const table = () => supabaseAdmin.from('escrow_transactions').select('id')

  for (const id of await ids('recovery', table().in('status', ['releasing', 'resolving']).lt('updated_at', ago(10 * 60_000)).limit(20))) {
    await attempt('recovery', id, () => resumeSettlement(id))
  }

  const reconciled = await attempt('reconciliation', undefined, () => reconcilePayments(50))
  for (const row of reconciled ?? []) {
    if (!row.reconciled && row.reason && !['nothing_to_do', 'missing_local_payment'].includes(row.reason)) {
      errors.push({ step: 'reconciliation', id: row.paymentId, error: row.reason })
    }
  }

  for (const id of await ids('secure_funds', table()
    .in('status', ['paid', 'disputed'])
    .is('stripe_capture_status', null)
    .lt('paid_at', ago(SECURE_FUNDS_AFTER_DAYS * 86_400_000))
    .limit(20))) {
    await attempt('secure_funds', id, () => secureFunds(id))
  }

  const results: { id: string; success: boolean; payoutPending?: boolean }[] = []
  for (const id of await ids('release', table().eq('status', 'paid').lt('release_due_at', new Date().toISOString()).order('release_due_at').limit(20))) {
    const result = await attempt('release', id, () =>
      releaseEscrow(id, 'paid', { actor: 'system', actorId: 'cron-auto-release', reason: 'auto_release_timeout' }))
    results.push({ id, success: result?.status === 'released', ...(result?.payoutPending && { payoutPending: true }) })
  }

  await attempt('commissions', undefined, () => backfillCommissions())

  return NextResponse.json({
    processed: results.length,
    successCount: results.filter((r) => r.success).length,
    results,
    errors,
  }, { status: errors.length ? 500 : 200 })
}
