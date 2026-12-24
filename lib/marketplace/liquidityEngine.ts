/**
 * Marketplace Liquidity Engine
 *
 * Entry point for matching + lead distribution.
 * Flow: onNewRequest → matchPartnersForRequest → createLeadAssignments
 *       → notifyFirst → (cron escalates if no response)
 *
 * Lead escalation model:
 *   Rank 1 contractor notified immediately, has LEAD_SLA_HOURS to respond.
 *   If no response → cron marks expired, activates rank 2, notifies them.
 *   Repeats until someone responds or all ranks exhausted.
 */

import { matchPartnersForRequest, LEAD_SLA_HOURS, type MatchResult } from '@/lib/agents/matching/smartMatchingAgent'
import { taskOrchestrator } from '@/lib/services/taskOrchestrator'
import { workerBroadcast } from './workerBroadcast'
import { instantOffer } from './instantOffer'
import { createAdminClient } from '@/lib/supabase/server'
import { sendNotification } from '@/lib/notifications'

function slaHoursForUrgency(urgency: string | null): number {
  switch (urgency) {
    case 'nujno': return 1
    case 'kmalu': return 2
    default: return LEAD_SLA_HOURS
  }
}

export const liquidityEngine = {
  /**
   * Called when a new povprasevanje is created.
   * Runs matching, creates lead_assignments, notifies rank-1 contractor.
   */
  async onNewRequest(
    requestId: string,
    lat: number | null | undefined,
    lng: number | null | undefined,
    categoryId: string | null | undefined,
    userId: string
  ): Promise<{ success: boolean }> {
    try {
      console.log(JSON.stringify({
        level: 'info',
        event: 'liquidity_engine_start',
        requestId, categoryId,
      }))

      // 1. Find matching partners
      const matchResult = await matchPartnersForRequest({ requestId, lat, lng, categoryId })

      if (!matchResult.matches || matchResult.matches.length === 0) {
        console.warn(JSON.stringify({
          level: 'warn',
          event: 'no_matches_found',
          requestId,
          error: matchResult.error,
        }))

        // P1 fix: only enqueue if not already in retry queue (prevents re-enqueue from retry cron)
        const supabaseRetry = createAdminClient()
        const { data: existing } = await (supabaseRetry as any)
          .from('lead_retry_queue')
          .select('id')
          .eq('povprasevanje_id', requestId)
          .maybeSingle()

        if (!existing && categoryId) {
          const { error: retryError } = await (supabaseRetry as any).from('lead_retry_queue').insert({
            povprasevanje_id: requestId,
            lat: matchResult.location?.lat ?? null,
            lng: matchResult.location?.lng ?? null,
            category_id: categoryId,
            user_id: userId,
            next_retry_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            last_error: matchResult.error ?? 'no_matches',
          })
          if (retryError) console.error('[LiquidityEngine] Failed to enqueue retry:', retryError.message)
        }

        // P2 fix: leave task in current state ('new'), not 'matched' — no match happened
        return { success: false }
      }

      // Fetch urgency to set correct SLA times
      const supabaseForUrgency = createAdminClient()
      const { data: povData } = await supabaseForUrgency
        .from('povprasevanja')
        .select('urgency')
        .eq('id', requestId)
        .single()
      const urgency = (povData as any)?.urgency as string | null

      // 2. Persist lead_assignments for all matches (rank 1 = active, rest = skipped until escalated)
      const fallbackFlags = (matchResult as any).fallbackSteps ?? []
      const assigned = await this.createLeadAssignments(requestId, matchResult.matches, urgency, fallbackFlags, 'system')
      if (!assigned) return { success: false }

      // 3. Try instant offer for rank-1 (PRO+ only)
      const rank1 = matchResult.matches[0]
      await this.tryInstantOffer(requestId, rank1.partnerId)

      // 4. Notify rank-1 only (escalation handled by cron)
      await workerBroadcast.notifyMatched(requestId, [rank1.partnerId])

      // 5. Update task status to 'matched'
      // requestId is a povpraševanje; only the older flow also has a task for it.
      // The leads are already saved, so this must not turn into a retry.
      try {
        await taskOrchestrator.updateTaskStatus(requestId, 'matched', {
          matchCount: matchResult.matches.length,
          topPartnerId: rank1.partnerId,
          topScore: rank1.score,
        })
      } catch (error) {
        console.warn('[LiquidityEngine] Task status not updated (non-fatal):', String(error))
      }

      console.log(JSON.stringify({
        level: 'info',
        event: 'liquidity_engine_done',
        requestId,
        rank1PartnerId: rank1.partnerId,
        rank1Score: rank1.score,
        totalMatches: matchResult.matches.length,
        slaHours: slaHoursForUrgency(urgency),
      }))
      return { success: true }
    } catch (error) {
      console.error(JSON.stringify({
        level: 'error',
        event: 'liquidity_engine_error',
        requestId,
        error: error instanceof Error ? error.message : String(error),
      }))
      return { success: false }
    }
  },

  /**
   * Write lead_assignments rows for all matched partners.
   * Rank 1 → status='pending' (SLA clock starts now).
   * Ranks 2–N → status='skipped' (activated by cron if rank-1 doesn't respond).
   * Also increments active_lead_count and last_lead_assigned_at for rank-1 only.
   */
  async createLeadAssignments(
    requestId: string,
    matches: MatchResult[],
    urgency?: string | null,
    fallbackFlags: string[] = [],
    assignedBy = 'system',
  ): Promise<boolean> {
    const supabase = createAdminClient()
    const slaHours = slaHoursForUrgency(urgency ?? null)
    const expiresAt = new Date(Date.now() + slaHours * 60 * 60 * 1000).toISOString()

    const rows = (matches as any[]).map((m: any, i: number) => ({
      povprasevanje_id: requestId,
      obrtnik_id: m.partnerId,
      rank: m.rank,
      score: m.score,
      status: i === 0 ? 'pending' : 'skipped',
      expires_at: i === 0 ? expiresAt : new Date(Date.now() + (slaHours * (i + 1)) * 60 * 60 * 1000).toISOString(),
      assigned_by: assignedBy,
      fallback_flags: fallbackFlags,
    }))

    const { error } = await supabase.from('lead_assignments' as any).insert(rows)
    if (error) {
      // 23505: a parallel run already assigned this request
      if (error.code === '23505') return true
      console.error('[LiquidityEngine] Failed to insert lead_assignments:', error.message)
      return false
    }

    // Increment active_lead_count + daily_leads_today + last_lead_assigned_at for rank-1
    if (rows.length > 0) {
      const rank1PartnerId = (matches as any[])[0].partnerId
      await (supabase as any).rpc('increment_active_leads', { p_obrtnik_id: rank1PartnerId })
      // P1 fix: also update daily counter so daily_lead_limit filter is effective
      const { error: dailyError } = await (supabase as any).rpc('increment_daily_leads', { p_obrtnik_id: rank1PartnerId })
      if (dailyError) console.warn('[LiquidityEngine] increment_daily_leads failed (non-fatal):', dailyError.message)
      // Notify PRO+ partners assigned via fallback step 3 (Rec 1)
      const overCapMatches = (matches as any[]).filter((m: any) =>
        fallbackFlags.includes('ignore_lead_cap_premium') &&
        m.rank === 1 &&
        (m.subscriptionTier?.toLowerCase() === 'pro' || m.subscriptionTier?.toLowerCase() === 'elite' || m.subscriptionTier?.toLowerCase() === 'enterprise')
      )
      for (const m of overCapMatches) {
        await sendNotification({
          userId: m.partnerId,
          type: 'lead_escalation',
          title: 'Dodeljeni ste bili zunaj rednega procesa',
          message: 'Prejeli ste lead izven vaše normalne kapacitete. Prosimo potrdite ali zavrnite v roku 1 ure.',
          link: '/partner-dashboard/povprasevanja',
          metadata: { povprasevanje_id: requestId, fallback_reason: 'lead_cap_skip' },
        })
      }
    }
    return true
  },

  /**
   * Check if partner has instant offer template + PRO plan → auto-draft offer.
   */
  async tryInstantOffer(requestId: string, partnerId: string): Promise<void> {
    try {
      const supabase = createAdminClient()
      const { data: partner } = await supabase
        .from('obrtnik_profiles')
        .select('enable_instant_offers, instant_offer_templates, plan_type')
        .eq('id', partnerId)
        .single() as any

      if (!(partner as any)?.enable_instant_offers) return
      if ((partner as any)?.plan_type !== 'PRO') return

      await instantOffer.generateForPartner(requestId, partnerId)
    } catch (error) {
      // Instant offer is optional — don't fail the pipeline
      console.warn('[LiquidityEngine] tryInstantOffer failed (non-fatal):', String(error))
    }
  },

  /**
   * Called by the lead-response-sla cron when a pending assignment expires.
   * Notifies the next ranked contractor.
   */
  async escalateLead(expiredAssignmentId: string): Promise<void> {
    try {
      const supabase = createAdminClient()

      // DB function marks old as expired + activates next rank
      const { data } = await (supabase as any).rpc('expire_lead_assignment', {
        p_assignment_id: expiredAssignmentId,
      })

      const next = Array.isArray(data) ? data[0] : data
      if (!next?.next_obrtnik_id) {
        console.log(JSON.stringify({
          level: 'info',
          event: 'escalation_exhausted',
          expiredAssignmentId,
        }))
        return
      }

      // Get povprasevanje_id for notification
      const { data: assignment } = await (supabase as any)
        .from('lead_assignments')
        .select('povprasevanje_id')
        .eq('obrtnik_id', next.next_obrtnik_id)
        .eq('status', 'pending')
        .single()

      if (!assignment?.povprasevanje_id) return

      await workerBroadcast.notifyMatched(assignment.povprasevanje_id, [next.next_obrtnik_id])

      console.log(JSON.stringify({
        level: 'info',
        event: 'lead_escalated',
        expiredAssignmentId,
        nextObrtnikId: next.next_obrtnik_id,
        nextRank: next.next_rank,
      }))
    } catch (error) {
      console.error('[LiquidityEngine] escalateLead error:', String(error))
    }
  },
}
