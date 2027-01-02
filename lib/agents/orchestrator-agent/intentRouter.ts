/**
 * Intent Router — Classifies user intent and routes to appropriate agent
 * 
 * Calls Claude to understand what the user wants and extracts relevant parameters.
 * Returns an intent that the OrchestratorAgent uses to route to the right specialist.
 */

import { CLAUDE_SONNET, claudeParams } from '@/lib/ai/models'
import { getAnthropicClient } from '@/lib/ai/provider-pool'
import type { AgentType } from '../base/types'
import type { ConversationState } from '@/lib/agent/memory/shortTerm'
import { DATA_NOTICE, asData, withData } from '@/lib/ai/untrusted'

export interface Intent {
  action: string              // e.g., 'createInquiry', 'releaseEscrow'
  targetAgent: AgentType      // Which agent should handle this
  confidence: number          // 0-1, lower values → ask for clarification
  extractedParams: Record<string, unknown>  // Parameters extracted from user message
}

/**
 * Map actions to their handling agents
 */
export const intentMap: Record<string, AgentType> = {
  // Inquiry actions
  'createInquiry': 'inquiry',
  'listInquiries': 'inquiry',
  'closeInquiry': 'inquiry',

  // Escrow actions
  'submitOffer': 'escrow',
  'acceptOffer': 'escrow',
  'captureEscrow': 'escrow',
  'releaseEscrow': 'escrow',
  'refundEscrow': 'escrow',
  'escrowStatus': 'escrow',

  // Dispute actions
  'openDispute': 'dispute',
  'resolveDispute': 'dispute',
  'disputeStatus': 'dispute',

  // Notify actions
  'sendNotification': 'notify',
  'updatePreferences': 'notify',

  // Code change actions
  'applyCodeChange': 'code_change',
  'batchCodeChanges': 'code_change',
}

/**
 * Route user message intent to correct agent
 * Calls Claude to classify intent and extract parameters
 */
export async function routeIntent(
  userMessage: string,
  context: ConversationState
): Promise<Intent> {
  try {
    const systemPrompt = `You are an intent classifier for LiftGO marketplace.
Your job is to understand what action the user wants to perform and extract relevant parameters.

Available actions:
${Object.entries(intentMap)
  .map(([action, agent]) => `- ${action} (handled by ${agent})`)
  .join('\n')}

The IDs of the user's session and of the active inquiry, offer and escrow come before the message, as data.
${DATA_NOTICE}

Respond with JSON in this exact format:
{
  "action": "string - one of the available actions above",
  "confidence": "number 0-1, higher if message is clear",
  "extractedParams": "object with extracted parameters (empty if unclear)",
  "clarificationNeeded": "string - if confidence < 0.6, ask user to clarify. Otherwise null"
}

Rules:
- If the user mentions a resource ID (inquiry, offer, escrow), include it in extractedParams
- For createInquiry, extract: title, description, location (city), categoryName, budget (if provided)
- If confidence < 0.6, set action to 'clarify' and include a clarification question
- Always return valid JSON
`

    const response = await getAnthropicClient().messages.create({
      ...claudeParams(CLAUDE_SONNET, 512),
      system: systemPrompt,
      messages: [
        {
          role: 'user',
          content: withData(userMessage, asData('session', {
            sessionId: context.sessionId,
            activeInquiryId: context.activeInquiryId ?? 'none',
            activeOfferId: context.activeOfferId ?? 'none',
            activeEscrowId: context.activeEscrowId ?? 'none',
          })),
        },
      ],
    })

    const textContent = response.content.find((b: any) => b.type === 'text')
    if (!textContent || textContent.type !== 'text') {
      return {
        action: 'clarify',
        targetAgent: 'orchestrator',
        confidence: 0,
        extractedParams: {
          clarification: "I didn't understand your request. Could you please rephrase?",
        },
      }
    }

    // Parse Claude response
    let parsed
    try {
      // Extract JSON from the response
      const jsonMatch = textContent.text.match(/\{[\s\S]*\}/)
      if (!jsonMatch) {
        throw new Error('No JSON found in response')
      }
      parsed = JSON.parse(jsonMatch[0])
    } catch (parseError) {
      console.error('[intentRouter] Failed to parse Claude response:', textContent.text)
      return {
        action: 'clarify',
        targetAgent: 'orchestrator',
        confidence: 0,
        extractedParams: {
          clarification: 'I had trouble understanding that. Could you try again?',
        },
      }
    }

    // Handle clarification case
    if (parsed.confidence < 0.6) {
      return {
        action: 'clarify',
        targetAgent: 'orchestrator',
        confidence: parsed.confidence,
        extractedParams: {
          clarification: parsed.clarificationNeeded,
        },
      }
    }

    // Look up the target agent for this action
    const targetAgent = intentMap[parsed.action] ?? 'orchestrator'

    return {
      action: parsed.action,
      targetAgent,
      confidence: parsed.confidence,
      extractedParams: parsed.extractedParams ?? {},
    }
  } catch (error) {
    console.error('[intentRouter] Error routing intent:', error)
    return {
      action: 'clarify',
      targetAgent: 'orchestrator',
      confidence: 0,
      extractedParams: {
        clarification: 'I encountered an error processing your request. Please try again.',
      },
    }
  }
}
