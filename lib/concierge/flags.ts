/** Feature flags for the additive AI Concierge layer. All default to off. See ENV_FLAGS.md. */
export type ConciergeFlag =
  | 'CONCIERGE_TRACE_ENABLED'
  | 'CONCIERGE_PLANNER_ENABLED'
  | 'CONCIERGE_TRACE_RESPONSE_ENABLED'
  | 'CONCIERGE_EVIDENCE_ENABLED'
  | 'CONCIERGE_APPROVAL_ENABLED'
  | 'LLM_POOL_ENABLED'

export function isFlagOn(flag: ConciergeFlag): boolean {
  return process.env[flag] === 'true'
}
