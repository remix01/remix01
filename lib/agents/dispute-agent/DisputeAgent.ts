import { getErrorMessage } from '@/lib/utils/error'
import { BaseAgent } from '../base/BaseAgent'
import type { AgentType, AgentMessage, AgentResponse } from '../base/types'
import { runGuardrails } from '@/lib/agent/guardrails'
import { checkPermission, assertOwnership, type Session } from '@/lib/agent/permissions'
import { assertEscrowTransition } from '@/lib/agent/state-machine'
import { messageBus } from '../base/MessageBus'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { v4 as uuidv4 } from 'uuid'

export class DisputeAgent extends BaseAgent {
  type: AgentType = 'dispute'
  handledActions = ['openDispute', 'resolveDispute', 'disputeStatus']

  async handle(message: AgentMessage): Promise<AgentResponse> {
    const startTime = Date.now()
    const span = this.trace(message.action)

    try {
      const { action, payload, userId, sessionId } = message

      switch (action) {
        case 'openDispute':
          return await this.openDispute(payload, userId, sessionId, startTime)
        case 'resolveDispute':
          return await this.resolveDispute(startTime)
        case 'disputeStatus':
          return await this.getStatus(payload, userId, startTime)
        default:
          return {
            success: false,
            error: `Unknown action: ${action}`,
            handledBy: this.type,
            durationMs: Date.now() - startTime,
          }
      }
    } catch (error: unknown) {
      this.log('error', { error: getErrorMessage(error) })
      return {
        success: false,
        error: getErrorMessage(error),
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }
  }

  private async openDispute(
    payload: any,
    userId: string,
    sessionId: string,
    startTime: number
  ): Promise<AgentResponse> {
    const { escrowId, reason, description } = payload

    // 1. Guardrails check
    try {
      const session: Session = { user: { id: userId, role: 'user' as any } }
      await runGuardrails('openDispute', payload, session)
    } catch (error: unknown) {
      this.log('guardrails_failed', { error: (error as any).error })
      return {
        success: false,
        error: (error as any).error || 'Validation failed',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }

    // 2. Permission: user must own the escrow
    try {
      const session: Session = { user: { id: userId, role: 'user' as any } }
      const permResult = await checkPermission('openDispute', payload, session)
      if (!permResult.allowed) {
        this.log('permission_denied', { error: permResult.error })
        return {
          success: false,
          error: permResult.error || 'Access denied',
          handledBy: this.type,
          durationMs: Date.now() - startTime,
        }
      }
    } catch (error: unknown) {
      this.log('permission_check_error', { error: getErrorMessage(error) })
      return {
        success: false,
        error: 'Permission check failed',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }

    // 3. State machine: escrow must be in 'paid' status to transition to 'disputed'
    try {
      await assertEscrowTransition(escrowId, 'disputed')
    } catch (error: unknown) {
      this.log('state_transition_blocked', { error: (error as any).error, escrowId })
      return {
        success: false,
        error: (error as any).error || 'Cannot open dispute on this escrow',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }

    // 4. DB: create dispute record and update escrow status
    const disputeId = uuidv4()
    try {
      const { error: insertError } = await supabaseAdmin
        .from('disputes')
        .insert({
          id: disputeId,
          escrow_id: escrowId,
          opened_by: userId,
          reason,
          description,
          status: 'open',
          created_at: new Date().toISOString(),
        })

      if (insertError) throw insertError

      // Update escrow status
      const { error: updateError } = await supabaseAdmin
        .from('escrows')
        .update({ status: 'disputed', updated_at: new Date().toISOString() })
        .eq('id', escrowId)

      if (updateError) throw updateError

      this.log('dispute_opened', { disputeId, escrowId, userId })
    } catch (error: unknown) {
      this.log('db_error', { error: getErrorMessage(error) })
      return {
        success: false,
        error: 'Failed to create dispute',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }

    // 5. Broadcast to NotifyAgent
    try {
      await messageBus.send({
        id: uuidv4(),
        from: this.type,
        to: 'notify',
        type: 'event',
        action: 'dispute_opened',
        payload: { disputeId, escrowId, userId, reason, description },
        userId,
        sessionId,
        correlationId: uuidv4(),
        timestamp: Date.now(),
        priority: 'normal',
      })
    } catch (error: unknown) {
      this.log('broadcast_failed', { error: getErrorMessage(error) })
      // Don't fail the response — notification is async
    }

    return {
      success: true,
      data: { disputeId, escrowId },
      handledBy: this.type,
      durationMs: Date.now() - startTime,
    }
  }

  /**
   * A dispute decides who gets the money. That is done by an admin, signed in, at
   * POST /api/admin/escrow/resolve-dispute - never through a chat message.
   */
  private async resolveDispute(startTime: number): Promise<AgentResponse> {
    this.log('money_action_refused', { action: 'resolveDispute' })
    return {
      success: false,
      error: 'Only admins can resolve disputes',
      handledBy: this.type,
      durationMs: Date.now() - startTime,
    }
  }

  private async getStatus(
    payload: any,
    userId: string,
    startTime: number
  ): Promise<AgentResponse> {
    const { disputeId } = payload

    try {
      const { data: dispute, error } = await supabaseAdmin
        .from('disputes')
        .select('*')
        .eq('id', disputeId)
        .single()

      if (error || !dispute) {
        return {
          success: false,
          error: 'Dispute not found',
          handledBy: this.type,
          durationMs: Date.now() - startTime,
        }
      }

      this.log('dispute_status_fetched', { disputeId })
      return {
        success: true,
        data: dispute,
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    } catch (error: unknown) {
      return {
        success: false,
        error: 'Failed to fetch dispute',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }
  }
}
