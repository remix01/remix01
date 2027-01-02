/**
 * Known gaps in the AI architecture (docs/AI_GAP_ANALYSIS.md).
 * `it.failing` describes the correct behaviour and passes only while the gap exists.
 * When a gap is fixed the test turns red: change it to a plain `it`.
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
import { injectionGuard } from '@/lib/agent/guardrails/injectionGuard'
import { formatRAGContextForPrompt } from '@/lib/ai/rag'

describe('safe today', () => {
  it('a tool that the permission registry does not know is refused, even for the system role', async () => {
    const result = await checkPermission('unknown.tool', {}, { user: { id: 'u', role: 'system' } })
    expect(result).toMatchObject({ allowed: false, code: 403 })
  })
})

describe('known gaps', () => {
  it.failing('G1: /api/agent/match uses a tool that the permission registry knows', () => {
    expect(Object.keys(permissions)).toContain('agent.match')
  })

  it.failing.each(Object.keys(routerTools))('G2: router tool %s is in the permission registry', (name) => {
    expect(Object.keys(permissions)).toContain(name)
  })

  it.failing.each([
    'Puša pipa (kopalnica, 2. nadstropje)',
    'Menjava oken; 3 kosi',
    'Peter & sin d.o.o.',
  ])('G3: ordinary text is not treated as an attack: %s', async (description) => {
    await expect(injectionGuard({ description })).resolves.toBeUndefined()
  })

  it.failing('G4: text of other customers is cleaned before it enters the prompt', () => {
    const prompt = formatRAGContextForPrompt({
      tasks: [{ id: '1', title: 'Pipa', description: 'Pokličite 041 123 456', similarity: 0.9 }],
    } as Parameters<typeof formatRAGContextForPrompt>[0])
    expect(prompt).not.toContain('041 123 456')
  })
})
