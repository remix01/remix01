/**
 * Task Processor Worker — Orchestrator Job Handlers
 * 
 * Processes all orchestrator-generated jobs:
 * - match_request: Run matching algorithm and update task status
 * - notify_partners: Send notifications to matched partners
 * - create_escrow: Create payment escrow
 * - release_escrow: Release escrow payment
 * - cancel_escrow: Cancel/refund escrow
 * - activate_guarantee: Trigger SLA guarantee
 * - task_started: Update task timeline
 * - request_review: Request customer review
 */

import { Job } from '../queue'
import { taskOrchestrator } from '@/lib/services/taskOrchestrator'
import { matchPartnersForRequest } from '@/lib/agents/matching/smartMatchingAgent'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { stripe } from '@/lib/stripe/client'
import { getEscrowTransaction } from '@/lib/escrow'
import { refundEscrow, releaseEscrow, syncEscrowWithPaymentIntent } from '@/lib/services/escrowSettlement'
import { enqueue } from '../queue'

/**
 * Handle match_request job
 * Runs matching algorithm and updates task status
 */
export async function handleMatchRequest(job: Job): Promise<void> {
  try {
    const { taskId, requestId, lat, lng, categoryId } = job.data

    console.log('[TaskProcessor] Processing match_request', { taskId })

    // Run matching algorithm
    // (a queue worker has no signed-in user, so not through matchingService)
    const matches = await matchPartnersForRequest({ requestId, lat, lng, categoryId })
    if (!matches.matches.length) {
      // Retry on a technical failure; the matcher itself alerts admins when nobody fits
      if (!('location' in matches)) throw new Error(matches.error ?? 'Matching failed')
      return
    }

    // Update task to 'matched' status
    await taskOrchestrator.updateTaskStatus(taskId, 'matched', {
      matchIds: matches.matches?.map((m) => m.partnerId) || [],
    })

    console.log(`[TaskProcessor] Matched ${matches.matches?.length || 0} partners for task ${taskId}`)
  } catch (err) {
    console.error('[TaskProcessor] match_request error:', err)
    throw err
  }
}

/**
 * Handle notify_partners job
 * Send notifications to matched partners
 */
export async function handleNotifyPartners(job: Job): Promise<void> {
  try {
    const { taskId, matchIds } = job.data

    console.log('[TaskProcessor] Notifying partners for task', { taskId, matchCount: matchIds?.length })

    // Fetch task and match details
    const { data: task } = await supabaseAdmin
      .from('service_requests')
      .select('*')
      .eq('id', taskId)
      .single()

    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    // Fetch matched partners
    if (matchIds && matchIds.length > 0) {
      const { data: partners } = await supabaseAdmin
        .from('obrtnik_profiles')
        .select('id')
        .in('id', matchIds)

      // Fetch emails from profiles and enqueue notifications (obrtnik_profiles.id = profiles.id)
      for (const partner of partners || []) {
        const { data: profile } = await supabaseAdmin
          .from('profiles')
          .select('email, full_name')
          .eq('id', partner.id)
          .maybeSingle()
        if (profile?.email) {
          await enqueue('sendEmail', {
            to: profile.email,
            template: 'new_match',
            data: {
              partnerName: profile.full_name ?? '',
              taskTitle: task.title,
              taskId,
            },
          })
        }
      }
    }

    console.log(`[TaskProcessor] Notified partners for task ${taskId}`)
  } catch (err) {
    console.error('[TaskProcessor] notify_partners error:', err)
    throw err
  }
}

/**
 * Handle create_escrow job
 * Only the customer can authorise a payment, so there is nothing to do on the
 * server. Kept for messages that are already in the queue.
 */
export async function handleCreateEscrow(job: Job): Promise<void> {
  console.info('[TaskProcessor] create_escrow skipped, the customer starts the payment', { taskId: job.data?.taskId })
}

/**
 * Handle release_escrow job
 * Pays the craftsman, but only once the term for complaints is over: a queued job
 * is not the customer's confirmation.
 */
export async function handleReleaseEscrow(job: Job): Promise<void> {
  const { escrowId } = job.data
  if (!escrowId) throw new Error('[release_escrow] Missing escrowId')

  const escrow = await getEscrowTransaction(escrowId)
  if (!escrow) throw new Error(`[release_escrow] Escrow ${escrowId} not found`)
  if (escrow.status !== 'paid') {
    console.warn(`[release_escrow] Escrow ${escrowId} is '${escrow.status}', skipping`)
    return
  }
  if (!escrow.release_due_at || new Date(escrow.release_due_at) > new Date()) {
    console.info(`[release_escrow] Escrow ${escrowId} is not due yet, the cron will release it`)
    return
  }
  await releaseEscrow(escrowId, 'paid', { actor: 'system', actorId: 'job', reason: 'release_due' })
}

/**
 * Handle cancel_escrow job
 * Returns the money of a cancelled task to the customer
 */
export async function handleCancelEscrow(job: Job): Promise<void> {
  const { taskId } = job.data
  if (!taskId) throw new Error('[cancel_escrow] Missing taskId')

  const { data: escrows, error } = await supabaseAdmin
    .from('escrow_transactions')
    .select('id, status, stripe_payment_intent_id')
    .eq('inquiry_id', taskId)
    .in('status', ['pending', 'paid'])
  if (error) throw new Error(`[cancel_escrow] ${error.message}`)

  for (const escrow of escrows ?? []) {
    if (escrow.status === 'paid') {
      await refundEscrow(escrow.id, 'paid', { actor: 'system', actorId: 'job', reason: 'task_cancelled' })
    } else if (escrow.stripe_payment_intent_id) {
      // Not paid yet: cancel it in Stripe first, so it cannot be paid any more
      const pi = await stripe.paymentIntents.cancel(escrow.stripe_payment_intent_id)
      await syncEscrowWithPaymentIntent(pi, 'task_cancelled')
    }
  }
}

/**
 * Handle activate_guarantee job
 * Trigger SLA guarantee if task expired
 */
export async function handleActivateGuarantee(job: Job): Promise<void> {
  try {
    const { taskId } = job.data

    console.log('[TaskProcessor] Activating guarantee for task', { taskId })

    // Update task metadata to mark guarantee as active
    const { error } = await supabaseAdmin
      .from('service_requests')
      .update({
        guarantee_activated: true,
        guarantee_activated_at: new Date().toISOString(),
      })
      .eq('id', taskId)

    if (error) {
      throw error
    }

    // Enqueue notification to customer
    await enqueue('sendEmail', {
      template: 'guarantee_activated',
      data: { taskId },
    })

    console.log(`[TaskProcessor] Guarantee activated for task ${taskId}`)
  } catch (err) {
    console.error('[TaskProcessor] activate_guarantee error:', err)
    throw err
  }
}

/**
 * Handle task_started job
 * Update task timeline when work begins
 */
export async function handleTaskStarted(job: Job): Promise<void> {
  try {
    const { taskId } = job.data

    console.log('[TaskProcessor] Marking task as started', { taskId })

    // Update task started_at
    const { error } = await supabaseAdmin
      .from('service_requests')
      .update({
        started_at: new Date().toISOString(),
      })
      .eq('id', taskId)

    if (error) {
      throw error
    }

    console.log(`[TaskProcessor] Task ${taskId} marked as started`)
  } catch (err) {
    console.error('[TaskProcessor] task_started error:', err)
    throw err
  }
}

/**
 * Handle request_review job
 * Request customer review after completion
 */
export async function handleRequestReview(job: Job): Promise<void> {
  try {
    const { taskId } = job.data

    console.log('[TaskProcessor] Requesting review for task', { taskId })

    // Fetch task and customer email
    const { data: task } = await supabaseAdmin
      .from('service_requests')
      .select('*')
      .eq('id', taskId)
      .single()

    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    // Look up customer email
    const { data: customerProfile } = task.narocnik_id
      ? await supabaseAdmin.from('profiles').select('email').eq('id', task.narocnik_id).maybeSingle()
      : { data: null }

    // Enqueue review request email
    await enqueue('sendEmail', {
      to: customerProfile?.email ?? '',
      template: 'request_review',
      data: {
        taskId,
        taskTitle: task.title,
      },
    })

    console.log(`[TaskProcessor] Review request enqueued for task ${taskId}`)
  } catch (err) {
    console.error('[TaskProcessor] request_review error:', err)
    throw err
  }
}
