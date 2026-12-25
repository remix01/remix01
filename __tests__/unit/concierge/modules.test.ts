const insert = jest.fn()
let readRows: unknown[] = []
const getUser = jest.fn()

jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: () => ({
      insert: (row: unknown) => ({ abortSignal: () => insert(row) }),
      select: () => ({ eq: () => ({ order: async () => ({ data: readRows, error: null }) }) }),
    }),
  },
}))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }))
jest.mock('@/lib/concierge/run-agent', () => ({ runConciergeAgent: jest.fn() }))
jest.mock('@/lib/dal/obrtniki', () => ({ getActiveSpecialnosti: jest.fn(), listVerifiedObrtniki: jest.fn() }))

import { requestApproval, requiresApproval } from '@/lib/concierge/approval'
import { planAndMatch } from '@/lib/concierge/plan-and-match'
import { planFromDescription } from '@/lib/concierge/planner'
import { runConciergeAgent } from '@/lib/concierge/run-agent'
import { logExplorationEvent } from '@/lib/concierge/trace'
import { getActiveSpecialnosti, listVerifiedObrtniki } from '@/lib/dal/obrtniki'
import { GET as getTrace } from '@/app/api/concierge/trace/[requestId]/route'
import { GET as getEvidence } from '@/app/api/concierge/evidence/[requestId]/route'

const ID = '11111111-1111-4111-8111-111111111111'
const llm = runConciergeAgent as jest.Mock
const listMasters = listVerifiedObrtniki as jest.Mock
const context = { requestId: ID, userId: 'u1', language: 'sl' as const }

const master = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  business_name: `Mojster ${id}`,
  is_verified: true,
  is_available: true,
  avg_rating: 4,
  total_reviews: 3,
  hourly_rate: 30,
  profiles: { location_city: 'Ljubljana', email: 'secret@example.com', phone: '040000000' },
  ...over,
})
const reply = (value: unknown) => llm.mockResolvedValue({ response: '```json\n' + JSON.stringify(value) + '\n```' })

const FLAGS = ['CONCIERGE_TRACE_ENABLED', 'CONCIERGE_EVIDENCE_ENABLED', 'CONCIERGE_APPROVAL_ENABLED']

beforeEach(() => {
  jest.clearAllMocks()
  readRows = []
  insert.mockResolvedValue({ error: null })
  getUser.mockResolvedValue({ data: { user: null } })
  ;(getActiveSpecialnosti as jest.Mock).mockResolvedValue([
    { slug: 'vodovod', name: 'Vodovod' },
    { slug: 'elektrika', name: 'Elektrika' },
  ])
  listMasters.mockResolvedValue([master('a')])
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  process.env.CONCIERGE_TRACE_ENABLED = 'true'
})
afterEach(() => {
  FLAGS.forEach((f) => delete process.env[f])
  jest.restoreAllMocks()
})

describe('trace', () => {
  it('writes nothing while the flag is off', async () => {
    delete process.env.CONCIERGE_TRACE_ENABLED
    await logExplorationEvent(ID, 'x', {})
    expect(insert).not.toHaveBeenCalled()
  })

  it('never throws when the write fails', async () => {
    insert.mockRejectedValueOnce(new Error('down'))
    await expect(logExplorationEvent(ID, 'x')).resolves.toBeUndefined()
    insert.mockResolvedValueOnce({ error: { code: '42P01' } })
    await expect(logExplorationEvent(ID, 'x')).resolves.toBeUndefined()
  })
})

describe('planFromDescription', () => {
  it('returns a structured plan and drops unknown categories', async () => {
    reply({ categories: ['vodovod', 'made-up', 'elektrika'], urgency: 'nujno', location: 'Ljubljana', suggestedImprovements: ['Dodajte sliko'] })
    const plan = await planFromDescription('Pušča cev, kličite 040123456', context)
    expect(plan).toMatchObject({
      category: 'vodovod',
      urgency: 'nujno',
      location: 'Ljubljana',
      suggestedImprovements: ['Dodajte sliko'],
    })
    expect(plan.intents.map((i) => i.category.slug)).toEqual(['vodovod', 'elektrika'])
  })

  it('logs intent_created without the description', async () => {
    reply({ categories: ['vodovod'], suggestedImprovements: ['Telefon 040123456'] })
    await planFromDescription('Pušča cev, kličite 040123456', context)
    expect(insert.mock.calls[0][0]).toMatchObject({ request_id: ID, event_type: 'intent_created' })
    expect(JSON.stringify(insert.mock.calls)).not.toContain('040123456')
  })

  it('rejects unusable model output', async () => {
    llm.mockResolvedValue({ response: 'Živjo!' })
    await expect(planFromDescription('x', context)).rejects.toThrow()
  })
})

describe('planAndMatch', () => {
  it('ranks verified masters, stores evidence and leaks no contact details', async () => {
    reply({ categories: ['vodovod'], location: 'Ljubljana' })
    listMasters.mockResolvedValue([
      master('far', { profiles: { location_city: 'Koper' } }),
      master('near', { avg_rating: 5 }),
      master('fake', { is_verified: false, avg_rating: 5 }),
    ])
    const text = await planAndMatch('Pušča cev', context)
    expect(text!.indexOf('/mojstri/near')).toBeLessThan(text!.indexOf('/mojstri/far'))
    expect(text).not.toContain('/mojstri/fake')

    const found = insert.mock.calls.map(([row]) => row).filter((r) => r.event_type === 'match_found')
    expect(found[0].payload).toMatchObject({ masterId: 'near', score: 80, price: 30, availability: 'available', distance: null })
    expect(found[0].payload.reasons.length).toBeGreaterThan(0)
    expect(text + JSON.stringify(insert.mock.calls)).not.toMatch(/secret@example|040000000/)
  })

  it.each([
    ['the model fails', () => llm.mockRejectedValue(new Error('down'))],
    ['it is not a service request', () => reply({ categories: [] })],
    ['nobody matches', () => { reply({ categories: ['vodovod'] }); listMasters.mockResolvedValue([]) }],
    ['the query fails', () => { reply({ categories: ['vodovod'] }); listMasters.mockRejectedValue(new Error('db')) }],
  ])('returns null for the fallback when %s', async (_name, arrange) => {
    arrange()
    await expect(planAndMatch('x', context)).resolves.toBeNull()
  })
})

describe('requiresApproval', () => {
  const config = { enabled: true, sensitiveActions: ['send_inquiry_to_masters'] }

  it('follows the configuration', () => {
    expect(requiresApproval('send_inquiry_to_masters', config)).toBe(true)
    expect(requiresApproval('read_catalogue', config)).toBe(false)
    expect(requiresApproval('send_inquiry_to_masters', { ...config, enabled: false })).toBe(false)
  })

  it('is off by default and on with the flag', () => {
    expect(requiresApproval('publish_offer')).toBe(false)
    process.env.CONCIERGE_APPROVAL_ENABLED = 'true'
    expect(requiresApproval('publish_offer')).toBe(true)
  })

  it('records approval_requested', async () => {
    await requestApproval(ID, 'publish_offer')
    expect(insert.mock.calls[0][0]).toMatchObject({ event_type: 'approval_requested', payload: { action: 'publish_offer' } })
  })
})

describe('endpoints', () => {
  const call = (handler: typeof getTrace, requestId = ID) =>
    handler(new Request('http://localhost'), { params: Promise.resolve({ requestId }) })
  const event = (event_type: string, payload: Record<string, unknown>) => ({
    id: 'e', request_id: ID, event_type, payload, created_at: '2026-12-23T00:00:00Z',
  })

  it('answer 404 while their flag is off', async () => {
    readRows = [event('match_found', {})]
    delete process.env.CONCIERGE_TRACE_ENABLED
    expect((await call(getTrace)).status).toBe(404)
    expect((await call(getEvidence)).status).toBe(404)
  })

  it('answer 404 for malformed and unknown ids', async () => {
    expect((await call(getTrace)).status).toBe(404)
    readRows = [event('x', {})]
    expect((await call(getTrace, 'not-a-uuid')).status).toBe(404)
  })

  it('show a signed-in trace to its owner only', async () => {
    readRows = [event('intent_created', { user_id: 'u1', urgency: 'nujno' })]
    expect((await call(getTrace)).status).toBe(404)
    getUser.mockResolvedValue({ data: { user: { id: 'u2' } } })
    expect((await call(getTrace)).status).toBe(404)
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } } })
    const res = await call(getTrace)
    expect(res.status).toBe(200)
    expect((await res.json()).data.events[0].payload).toEqual({ urgency: 'nujno' })
  })

  it('evidence returns only recommendations', async () => {
    process.env.CONCIERGE_EVIDENCE_ENABLED = 'true'
    readRows = [event('category_detected', {}), event('match_found', { masterId: 'a', reasons: ['r'] })]
    const body = await (await call(getEvidence)).json()
    expect(body.data.recommendations).toEqual([{ masterId: 'a', reasons: ['r'] }])
  })
})
