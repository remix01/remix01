import { fakeSupabase } from '../../helpers/fakeSupabase'

const REQ = '11111111-1111-4111-8111-111111111111'
const db = fakeSupabase({
  tasks: [{ id: 'x', customer_id: 'stranka' }, { id: 'y', customer_id: 'druga-stranka' }],
  povprasevanja: [{ id: REQ, title: 'Pipa', narocnik_id: 'stranka', obrtnik_id: null }],
  ponudbe: [{ id: 'p1', povprasevanje_id: REQ, obrtnik_id: 'mojster', status: 'sprejeta', price_estimate: 100 }],
})
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => db.client.from(t) } }))
jest.mock('@/lib/ai/rag', () => ({
  ...jest.requireActual('@/lib/ai/rag'),
  searchTasks: async () => [
    { id: 'x', title: 'Podobno', description: 'Pokličite 041 111 222', similarity: 0.9 },
    { id: 'y', title: 'Janez Novak, Celovška 1', description: 'd', similarity: 0.8 },
  ],
}))
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => db.client.from(t) }) }))

import { executeTool, getToolsForAgent, AI_TOOLS, TOOL_HANDLERS } from '@/lib/ai/tools'
import { getRequestAccess } from '@/lib/ai/request-access'

const as = (userId: string, agentType = 'support_agent') => ({ userId, agentType })
const body = (r: any) => JSON.parse(r.content)

beforeEach(() => { process.env.AI_RAG_ENABLED = 'true' })
afterAll(() => { delete process.env.AI_RAG_ENABLED })

describe('AI tool access', () => {
  it('offers no tool that runs code or edits files', () => {
    const names = [...AI_TOOLS.map((t) => t.name), ...Object.keys(TOOL_HANDLERS)]
    expect(names.filter((n) => /sandbox|execute|edit|apply/.test(n))).toEqual([])
    expect(getToolsForAgent('support_agent').map((t) => t.name).sort()).toEqual(['get_task_details', 'search_similar_tasks'])
  })

  it('refuses tools outside the agent\'s list, even when the model asks for them', async () => {
    for (const [tool, agent] of [['execute_code_in_sandbox', 'support_agent'], ['get_market_price_range', 'support_agent'],
      ['get_task_details', 'neznan'], ['get_task_details', 'constructor'], ['toString', 'support_agent']]) {
      expect((await executeTool(tool, {}, as('stranka', agent))).is_error).toBe(true)
    }
    expect(getToolsForAgent('neznan')).toEqual([])
  })

  it('shows a request only to its customer and involved craftsmen', async () => {
    expect((await executeTool('get_task_details', { task_id: REQ }, as('stranka'))).is_error).toBe(false)
    expect((await executeTool('get_task_details', { task_id: REQ }, as('mojster'))).is_error).toBe(false)
    const denied = await executeTool('get_task_details', { task_id: REQ }, as('tujec'))
    const missing = await executeTool('get_task_details', { task_id: REQ.replace(/1/g, '2') }, as('tujec'))
    expect(denied.is_error).toBe(true)
    expect(denied.content).toEqual(missing.content)
  })

  it('finds only the requests of the same customer', async () => {
    const search = async (user: string) => body(await executeTool('search_similar_tasks', { query: 'pipa' }, as(user)))
    expect(await search('stranka')).toEqual([{ title: 'Podobno', similarity: 0.9 }])
    expect(await search('tujec')).toEqual([])
  })

  it('has no search over requests while RAG is off', async () => {
    delete process.env.AI_RAG_ENABLED
    expect(getToolsForAgent('support_agent').map((t) => t.name)).toEqual(['get_task_details'])
    expect((await executeTool('search_similar_tasks', { query: 'pipa' }, as('stranka'))).is_error).toBe(true)
  })

  it('hides the price range when it would reveal single offers', async () => {
    expect(body(await executeTool('get_market_price_range', {}, as('x', 'offer_comparison'))).sample_size).toBe(0)
  })

  it('distinguishes owner, craftsman and stranger', async () => {
    expect(await getRequestAccess('stranka', REQ)).toBe('owner')
    expect(await getRequestAccess('mojster', REQ)).toBe('craftsman')
    expect(await getRequestAccess('tujec', REQ)).toBeNull()
    expect(await getRequestAccess('stranka', 'ni-uuid')).toBeNull()
  })
})
