import { isFlagOn } from './flags'

/**
 * Cache scope for planner answers. The city decides who is recommended, and an
 * answer cached while tracing was off has no evidence to point at later.
 */
export function plannerCacheScope(city: unknown): string {
  const normalizedCity = typeof city === 'string' ? city.trim().toLowerCase() : ''
  return `planner:${isFlagOn('CONCIERGE_TRACE_ENABLED') ? 'traced:' : ''}${JSON.stringify(normalizedCity)}:`
}

const ENTRY = /^([0-9a-f-]{36})\n([\s\S]*)$/

/** Keeps the answer and the request that produced it in one entry, so they expire together. */
export function encodePlannerCache(requestId: string, message: string): string {
  return `${requestId}\n${message}`
}

export function decodePlannerCache(entry: string): { requestId: string | null; message: string } {
  const match = ENTRY.exec(entry)
  return match ? { requestId: match[1], message: match[2] } : { requestId: null, message: entry }
}
