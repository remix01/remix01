/**
 * Known gaps in the AI architecture (docs/AI_GAP_ANALYSIS.md).
 * `it.failing` describes the correct behaviour and passes only while the gap exists.
 * When a gap is fixed the test turns red: change it to a plain `it`.
 * G1, G3 and G4 are fixed: their plain tests are in the pull requests #884 and #885.
 */
jest.mock('@/lib/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: {} }))
jest.mock('@/lib/observability', () => ({
  agentLogger: new Proxy({}, { get: () => jest.fn() }),
}))
jest.mock('@/lib/observability/alerting', () => ({ anomalyDetector: { record: jest.fn() } }))
jest.mock('@/lib/agent/guardrails/rateGuard', () => ({ rateGuard: jest.fn() }))

import { checkPermission, toolRegistry as permissions } from '@/lib/agent/permissions'
import { toolRegistry as routerTools } from '@/lib/agent/tool-router'

describe('safe today', () => {
  it('a tool that the permission registry does not know is refused, even for the system role', async () => {
    const result = await checkPermission('unknown.tool', {}, { user: { id: 'u', role: 'system' } })
    expect(result).toMatchObject({ allowed: false, code: 403 })
  })
})

describe('known gaps', () => {
  // Money tools stay out of the registry on purpose: nothing may move money from a chat
  it.failing.each(Object.keys(routerTools).filter((name) => !name.endsWith('Escrow')))('G2: router tool %s is in the permission registry', (name) => {
    expect(Object.keys(permissions)).toContain(name)
  })
})
