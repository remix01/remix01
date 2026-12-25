import 'server-only'

import { isFlagOn } from './flags'
import { logExplorationEvent } from './trace'

export type ConciergeAction = 'send_inquiry_to_masters' | 'publish_offer'

export interface ApprovalConfig {
  enabled: boolean
  sensitiveActions: readonly string[]
}

const SENSITIVE_ACTIONS: readonly ConciergeAction[] = ['send_inquiry_to_masters', 'publish_offer']

function defaultConfig(): ApprovalConfig {
  return { enabled: isFlagOn('CONCIERGE_APPROVAL_ENABLED'), sensitiveActions: SENSITIVE_ACTIONS }
}

export function requiresApproval(action: string, config: ApprovalConfig = defaultConfig()): boolean {
  return config.enabled && config.sensitiveActions.includes(action)
}

/** Records the request in the trace (only stored when CONCIERGE_TRACE_ENABLED). */
export async function requestApproval(requestId: string, action: ConciergeAction): Promise<void> {
  await logExplorationEvent(requestId, 'approval_requested', { action })
}
