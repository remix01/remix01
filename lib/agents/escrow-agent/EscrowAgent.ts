import { getErrorMessage } from '@/lib/utils/error'
import { BaseAgent } from '../base/BaseAgent'
import type { AgentType, AgentMessage, AgentResponse } from '../base/types'
import { runGuardrails } from '@/lib/agent/guardrails'
import { checkPermission, type Session } from '@/lib/agent/permissions'
import { workingMemory } from '@/lib/agent/memory/workingMemory'
import { messageBus } from '../base/MessageBus'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { tracer } from '@/lib/observability/tracing'
import { v4 as uuidv4 } from 'uuid'

export class EscrowAgent extends BaseAgent {
  type: AgentType = 'escrow'
  handledActions = ['submitOffer', 'acceptOffer', 'captureEscrow', 'releaseEscrow', 'refundEscrow', 'escrowStatus']

  async handle(message: AgentMessage): Promise<AgentResponse> {
    const startTime = Date.now()
    const span = this.trace(message.action)

    try {
      const { action, payload, userId, sessionId } = message

      // 1. Run guardrails on payload
      try {
        const session: Session = {
          user: { id: userId, role: 'user' as any }
        }
        await runGuardrails(action, payload, session)
      } catch (error: unknown) {
        this.log('guardrails_failed', { action, error: (error as any).error })
        return {
          success: false,
          error: (error as any).error || 'Guardrails validation failed',
          handledBy: this.type,
          durationMs: Date.now() - startTime,
        }
      }

      // 2. Run permission check
      try {
        const session: Session = {
          user: { id: userId, role: 'user' as any }
        }
        const permResult = await checkPermission(action, payload, session)
        if (!permResult.allowed) {
          this.log('permission_denied', { action, error: permResult.error })
          return {
            success: false,
            error: permResult.error || 'Access denied',
            handledBy: this.type,
            durationMs: Date.now() - startTime,
          }
        }
      } catch (error: unknown) {
        this.log('permission_check_failed', { action, error: getErrorMessage(error) })
        return {
          success: false,
          error: 'Permission check failed',
          handledBy: this.type,
          durationMs: Date.now() - startTime,
        }
      }

      // 3. For financial actions, check if already completed in this session
      if (['captureEscrow', 'releaseEscrow', 'refundEscrow'].includes(action)) {
        const state = workingMemory['store'].get(sessionId)
        if (state && state.completedActions.includes(action)) {
          this.log('duplicate_financial_action', { action, sessionId })
          return {
            success: false,
            error: 'This action has already been completed in this session',
            handledBy: this.type,
            durationMs: Date.now() - startTime,
          }
        }
      }

      // 4. Route to correct handler
      let response: AgentResponse
      switch (action) {
        case 'submitOffer':
          response = await this.submitOffer(payload as any, userId, sessionId, message.correlationId)
          break
        case 'acceptOffer':
          response = await this.acceptOffer(payload as any, userId, sessionId, message.correlationId)
          break
        case 'captureEscrow':
          response = this.moneyActionRefused(action)
          break
        case 'releaseEscrow':
          response = this.moneyActionRefused(action)
          break
        case 'refundEscrow':
          response = this.moneyActionRefused(action)
          break
        case 'escrowStatus':
          response = await this.getStatus(payload as any, userId)
          break
        default:
          response = {
            success: false,
            error: `Unknown action: ${action}`,
            handledBy: this.type,
            durationMs: Date.now() - startTime,
          }
      }

      return response
    } catch (error: unknown) {
      this.log('handler_error', { error: (error as Error)?.message })
      return {
        success: false,
        error: (error as Error)?.message || 'Internal agent error',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    } finally {
      tracer.endSpan(span)
    }
  }

  private async submitOffer(
    payload: { inquiryId: string; price: number; description?: string },
    userId: string,
    sessionId: string,
    correlationId: string
  ): Promise<AgentResponse> {
    const startTime = Date.now()
    try {
      const { data, error } = await supabaseAdmin
        .from('offers')
        .insert({
          request_id: payload.inquiryId,
          partner_id: userId,
          price: payload.price,
          title: payload.description ?? 'Offer',
          description: payload.description ?? '',
          status: 'pending',
          created_at: new Date().toISOString(),
        })
        .select()
        .single()

      if (error) {
        this.log('submit_offer_failed', { error: getErrorMessage(error) })
        return {
          success: false,
          error: 'Failed to submit offer',
          handledBy: this.type,
          durationMs: Date.now() - startTime,
        }
      }

      const eventMessage = {
        id: uuidv4(),
        from: this.type as AgentType,
        to: 'notify' as AgentType,
        type: 'event' as const,
        action: 'offer_submitted',
        payload: { offerId: data.id, inquiryId: payload.inquiryId, userId },
        correlationId,
        sessionId,
        userId,
        timestamp: Date.now(),
        priority: 'normal' as const,
      }

      try {
        await messageBus.send(eventMessage)
      } catch (err) {
        console.warn('[EscrowAgent] Failed to broadcast offer_submitted event:', err)
      }

      this.log('offer_submitted', { offerId: data.id, inquiryId: payload.inquiryId })

      return {
        success: true,
        data: { offerId: data.id },
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    } catch (error: unknown) {
      this.log('submit_offer_error', { error: (error as Error)?.message })
      return {
        success: false,
        error: (error as Error)?.message || 'Failed to submit offer',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }
  }

  private async acceptOffer(
    payload: { offerId: string },
    userId: string,
    sessionId: string,
    correlationId: string
  ): Promise<AgentResponse> {
    const startTime = Date.now()
    try {
      // Create escrow
      const { data, error } = await supabaseAdmin
        .from('escrows')
        .insert({
          offer_id: payload.offerId,
          status: 'pending',
          created_at: new Date().toISOString(),
        })
        .select()
        .single()

      if (error) {
        this.log('accept_offer_failed', { error: getErrorMessage(error) })
        return {
          success: false,
          error: 'Failed to accept offer',
          handledBy: this.type,
          durationMs: Date.now() - startTime,
        }
      }

      workingMemory.setFocus(sessionId, 'escrow', data.id, 'pending')

      const eventMessage = {
        id: uuidv4(),
        from: this.type as AgentType,
        to: 'notify' as AgentType,
        type: 'event' as const,
        action: 'escrow_created',
        payload: { escrowId: data.id, offerId: payload.offerId, userId },
        correlationId,
        sessionId,
        userId,
        timestamp: Date.now(),
        priority: 'normal' as const,
      }

      try {
        await messageBus.send(eventMessage)
      } catch (err) {
        console.warn('[EscrowAgent] Failed to broadcast escrow_created event:', err)
      }

      this.log('escrow_created', { escrowId: data.id, offerId: payload.offerId })

      return {
        success: true,
        data: { escrowId: data.id },
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    } catch (error: unknown) {
      this.log('accept_offer_error', { error: (error as Error)?.message })
      return {
        success: false,
        error: (error as Error)?.message || 'Failed to accept offer',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }
  }

  /**
   * Money moves only through lib/services/escrowSettlement.ts, started by the
   * customer's button, an admin or the cron - never by a chat message.
   */
  private moneyActionRefused(action: string): AgentResponse {
    this.log('money_action_refused', { action })
    return {
      success: false,
      error: 'Denarja prek pomočnika ni mogoče premikati. Uporabite gumb v aplikaciji.',
      handledBy: this.type,
      durationMs: 0,
    }
  }

  private async getStatus(payload: { escrowId: string }, userId: string): Promise<AgentResponse> {
    const startTime = Date.now()
    try {
      const { data, error } = await supabaseAdmin
        .from('escrows')
        .select('*')
        .eq('id', payload.escrowId)
        .single()

      if (error || !data) {
        this.log('get_status_failed', { error: (error as Error)?.message })
        return {
          success: false,
          error: 'Escrow not found',
          handledBy: this.type,
          durationMs: Date.now() - startTime,
        }
      }

      return {
        success: true,
        data: { escrow: data },
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    } catch (error: unknown) {
      this.log('get_status_error', { error: (error as Error)?.message })
      return {
        success: false,
        error: (error as Error)?.message || 'Failed to get escrow status',
        handledBy: this.type,
        durationMs: Date.now() - startTime,
      }
    }
  }
}
