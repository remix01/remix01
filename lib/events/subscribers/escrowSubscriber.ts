/**
 * Escrow Subscriber
 *
 * Task events never move money by themselves:
 * - task.accepted: the customer starts the payment (POST /api/payments/create-intent)
 *   and authorises the card; the server cannot do that for them.
 * - task.completed: the craftsman can set this status, so it is not a confirmation.
 *   The payout follows when the customer confirms (POST /api/escrow/release) or
 *   when release_due_at passes without a dispute (cron escrow-auto-release).
 */

import { eventBus } from '../eventBus'

export function registerEscrowSubscriber() {
  eventBus.on('task.completed', async (payload) => {
    console.info('[EscrowSubscriber] Task completed, payout waits for the customer', { taskId: payload.taskId })
  })
}
