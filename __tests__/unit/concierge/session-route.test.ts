/** Conversation over several requests: session, slots, chips, cards and cache. Only the model and stores are mocked. */
const getUser = jest.fn()
const create = jest.fn()
const masters = jest.fn()
const cache = new Map<string, string>()
let rows = new Map<string, any>()
let broken = false

jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => null }))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => table !== 'concierge_sessions' ? { insert: async () => ({ error: null }) } : {
      select: () => ({ eq: (_: string, id: string) => ({ maybeSingle: async () => broken ? { data: null, error: { message: 'down' } } : { data: rows.get(id) ?? null, error: null } }) }),
      upsert: async (row: any) => { if (broken) return { error: { message: 'down' } }; rows.set(row.session_id, JSON.parse(JSON.stringify(row))); return { error: null } },
      delete: () => ({
        eq: async (_: string, id: string) => { rows.delete(id); return { error: null } },
        lt: async (column: string, value: string) => {
          const old = [...rows].filter(([, row]) => new Date(row[column]) < new Date(value))
          old.forEach(([id]) => rows.delete(id))
          return { error: null, count: old.length }
        },
      }),
    },
  },
}))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }))
jest.mock('@/lib/dal/categories', () => ({
  getActiveCategoriesPublic: async () => [
    { slug: 'vodovodna-dela', name: 'Vodovodna dela' }, { slug: 'elektrika', name: 'Elektrika' }, { slug: 'vrtnarstvo', name: 'Vrtnarstvo' },
  ],
}))
jest.mock('@/lib/dal/obrtniki', () => ({ listVerifiedObrtniki: (...args: unknown[]) => masters(...args) }))
jest.mock('@/lib/ai-cache', () => ({
  buildCacheKey: (key: string) => key,
  getCachedResponse: async (key: string) => cache.get(key) ?? null,
  setCachedResponse: async (key: string, value: string) => { cache.set(key, value) },
}))
jest.mock('@/lib/ai/ai-guard', () => ({ isAIAvailable: () => true }))
jest.mock('@/lib/ai/provider-pool', () => ({ getAnthropicClient: () => ({ messages: { create } }) }))
jest.mock('@/lib/ai/orchestrator', () => ({
  assertAgentAllowed: jest.fn(), AgentAccessError: class extends Error {}, QuotaExceededError: class extends Error {},
}))

import { NextRequest } from 'next/server'
import { GET as cleanUp } from '@/app/api/cron/concierge-sessions-cleanup/route'
import { POST } from '@/app/api/v1/concierge/route'
import { ConciergeReplySchema } from '@/lib/ai/structured-output'

const HOUR = 3600_000
let cookie = ''
let ip = 0
const post = async (body: object) => {
  const res = await POST(new NextRequest('http://localhost/api/v1/concierge', {
    method: 'POST',
    headers: { 'x-forwarded-for': `10.1.0.${ip}`, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ language: 'sl', ...body }),
  }))
  const set = res.headers.get('set-cookie')
  if (set) cookie = set.split(';')[0]
  const json = await res.json()
  if (json.data) expect(ConciergeReplySchema.strict().safeParse(json.data).error).toBeUndefined()
  return { status: res.status, set, data: json.data }
}
const say = (output: object) => create.mockResolvedValueOnce({
  content: [{ type: 'text', text: JSON.stringify({ reply: 'V redu.', topic: 'same_job', slots: {}, actions: [], ...output }) }],
  stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 },
})
const types = (data: any) => data.actions.map((a: any) => a.type)
const chips = (data: any) => data.actions.filter((a: any) => a.type === 'fill_slot')
const cards = (data: any) => Object.fromEntries(data.cards.map((c: any) => [c.type, c]))
const session = () => rows.get(cookie.split('=')[1])
const slots = () => session().state.slots
const master = (id: string, city: string | null, rating: number, more = {}) => ({
  id, business_name: `Mojster ${id}`, description: 'Opis', tagline: null, is_verified: true, avg_rating: rating, total_reviews: rating ? 3 : 0,
  profiles: { location_city: city }, ...more,
})
const leak = { topic: 'new_job', slots: { category: 'vodovodna-dela', description: 'Pušča cev pod umivalnikom' } }

beforeEach(() => {
  create.mockReset()
  masters.mockReset().mockResolvedValue([])
  getUser.mockResolvedValue({ data: { user: null } })
  for (const method of ['log', 'warn', 'error'] as const) jest.spyOn(console, method).mockImplementation(() => {})
  rows = new Map(); cache.clear(); cookie = ''; broken = false; ip++
  process.env.ANTHROPIC_API_KEY = 'test'
})
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })

it('three questions fill the slots one by one; submitting is offered once the category and description are known', async () => {
  say({ topic: 'new_job' })
  let { data } = await post({ message: 'Potrebujem mojstra' })
  expect(data.reply).toContain('Katera vrsta dela')
  expect(types(data)).not.toContain('submit_inquiry')
  expect(data.canSubmitInquiry).toBe(false)
  // Only categories that exist in the database
  expect(chips(data).map((c: any) => c.value)).toEqual(['vodovodna-dela', 'elektrika'])

  ;({ data } = await post({ slot: { name: 'category', value: 'vodovodna-dela' } }))
  expect(data.reply).toContain('Kaj natančno')
  expect(types(data)).not.toContain('submit_inquiry')
  expect(slots()).toEqual({ category: 'vodovodna-dela' })

  say({ slots: { description: 'Pušča cev' } })
  ;({ data } = await post({ message: 'Pušča cev' }))
  expect(data.reply).toContain('Kje se nahaja')
  expect(types(data)[0]).toBe('submit_inquiry')
  expect(data.canSubmitInquiry).toBe(true)
  expect(cards(data).summary).toBeUndefined()

  say({ slots: { location: 'Ljubljana' } })
  ;({ data } = await post({ message: 'Ljubljana' }))
  expect(types(data)[0]).toBe('submit_inquiry')
  expect(cards(data).summary.slots).toEqual({ category: 'Vodovodna dela', description: 'Pušča cev', location: 'Ljubljana' })
  expect(slots()).toEqual({ category: 'vodovodna-dela', description: 'Pušča cev', location: 'Ljubljana' })
  expect(session().state).toMatchObject({ turn_count: 4, asked: 'urgency', last_reply_id: data.meta.request_id })
  // The model gets what is known and what was asked, as data in the message.
  expect(JSON.parse(create.mock.calls[2][0].messages[0].content)).toEqual({ message: 'Ljubljana', known: { category: 'vodovodna-dela', description: 'Pušča cev' }, asked: 'location' })
})

it('a question about another kind of work starts a new request, without the previous job', async () => {
  say({ ...leak, slots: { ...leak.slots, location: 'Koper', urgency: 'today' } })
  await post({ message: 'Pušča cev pod umivalnikom, Koper, danes' })
  say({ topic: 'new_job', slots: { category: 'elektrika', description: 'Pušča cev pod umivalnikom. Menjava vtičnice.' } })
  const { data } = await post({ message: 'Zamenjati je treba vtičnico' })
  expect(slots()).toEqual({ category: 'elektrika', description: 'Menjava vtičnice.', location: 'Koper' })
  expect(data.actions[0].payload).toMatchObject({ category: 'Elektrika', description: 'Menjava vtičnice.' })
})

describe('chips', () => {
  it('save the value, ask the next question in the language of the visitor, and never call the model', async () => {
    say({ ...leak, slots: { ...leak.slots, location: 'Koper' } })
    await post({ message: 'Pušča cev pod umivalnikom, Koper' })
    let { data } = await post({ slot: { name: 'urgency', value: 'today' }, language: 'en' })
    expect(data.reply).toBe('Noted.\n\nWhat is your approximate budget?')
    expect(chips(data)[0]).toEqual({ type: 'fill_slot', slot: 'budget', label: 'Up to €100', value: 'under_100' })
    ;({ data } = await post({ slot: { name: 'budget', value: '100_300' } }))
    expect(data.reply).toContain('Vse podatke imamo')
    expect(types(data)).toEqual(['submit_inquiry'])
    expect(data.actions[0].payload).toEqual({
      category_slug: 'vodovodna-dela', category: 'Vodovodna dela', location: 'Koper',
      description: 'Pušča cev pod umivalnikom\n\nNujnost: Danes. Proračun: 100–300 €.',
    })
    expect(slots()).toMatchObject({ urgency: 'today', budget: '100_300' })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('start a session when there is no cookie', async () => {
    const { set, data } = await post({ slot: { name: 'category', value: 'elektrika' } })
    expect(set).toContain('liftgo_concierge_session=')
    expect(slots()).toEqual({ category: 'elektrika' })
    expect(types(data)).toContain('ask_more')
    expect(create).not.toHaveBeenCalled()
  })

  it('keep a language that only the text can show', async () => {
    say({ topic: 'new_job' })
    await post({ message: 'Ich brauche einen Klempner fürs Badezimmer' })
    const { data } = await post({ slot: { name: 'category', value: 'vodovodna-dela' } })
    expect(data.reply).toBe('Notiert.\n\nWas genau ist zu tun?')
  })

  it('refuse a value that does not exist, or a request with both or neither', async () => {
    for (const body of [
      { slot: { name: 'category', value: 'izmišljena' } }, { slot: { name: 'urgency', value: 'jutri' } }, { slot: { name: 'admin', value: 'x' } },
      {}, { message: 'x', slot: { name: 'urgency', value: 'today' } },
    ]) expect((await post(body)).status).toBe(400)
    expect(rows.size).toBe(0)
  })

  it('count towards the limit per minute but not per day', async () => {
    for (let i = 0; i < 20; i++) expect((await post({ slot: { name: 'urgency', value: 'today' } })).status).toBe(200)
    const { status, data } = await post({ slot: { name: 'urgency', value: 'today' } })
    expect(status).toBe(429)
    expect(types(data)).toEqual(['submit_inquiry'])
  })

  it('get a safe reply when the session cannot be saved; a question is still answered', async () => {
    broken = true
    const chip = await post({ slot: { name: 'urgency', value: 'today' } })
    expect(chip.data.reply).toContain('trenutno ne more odgovoriti')
    say(leak)
    const { data, set } = await post({ message: 'Pušča cev' })
    expect(data.reply).toContain('V redu.')
    expect(set).toBeNull()
  })
})

describe('session', () => {
  it('is set in an httpOnly cookie for 24 hours, without the IP address', async () => {
    say(leak)
    const { set } = await post({ message: 'Pušča cev' })
    expect(set).toMatch(/^liftgo_concierge_session=[0-9a-f-]{36};/)
    expect(set).toMatch(/HttpOnly/i)
    expect(set).toMatch(/SameSite=lax/i)
    const ttl = new Date(session().expires_at).getTime() - Date.now()
    expect(ttl).toBeGreaterThan(24 * HOUR - 5000)
    expect(ttl).toBeLessThanOrEqual(24 * HOUR)
    expect(JSON.stringify([...rows])).not.toContain('10.1.0')
  })

  it('starts again after 24 hours and deletes the old row', async () => {
    say(leak)
    await post({ message: 'Pušča cev' })
    const old = cookie
    jest.useFakeTimers({ now: Date.now() + 24 * HOUR + 1000, doNotFake: ['nextTick', 'setImmediate'] })
    await post({ slot: { name: 'urgency', value: 'today' } })
    expect(cookie).not.toBe(old)
    expect(slots()).toEqual({ urgency: 'today' })
    expect(rows.size).toBe(1)
  })

  it('goes with a guest who signs in, and never to a signed-out visitor or another account', async () => {
    say(leak)
    await post({ message: 'Pušča cev' })
    const guest = cookie
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } } })
    await post({ slot: { name: 'urgency', value: 'today' } })
    expect(cookie).toBe(guest)
    expect(session().user_id).toBe('u1')

    for (const user of [null, { id: 'u2' }]) {
      cookie = guest
      getUser.mockResolvedValue({ data: { user } })
      const { data } = await post({ slot: { name: 'budget', value: 'no_limit' } })
      expect(cookie).not.toBe(guest)
      expect(slots()).toEqual({ budget: 'no_limit' })
      expect(JSON.stringify(data)).not.toContain('Pušča')
    }
    expect(rows.get(guest.split('=')[1]).state.slots.budget).toBeUndefined()
  })

  it('the daily job deletes only expired rows', async () => {
    rows.set('old', { expires_at: new Date(Date.now() - 1000).toISOString() })
    rows.set('active', { expires_at: new Date(Date.now() + 1000).toISOString() })
    process.env.CRON_SECRET = 's'
    const call = (authorization: string) => cleanUp(new NextRequest('http://localhost/x', { headers: { authorization } }))
    expect((await call('Bearer wrong')).status).toBe(401)
    expect(rows.size).toBe(2)
    expect(await (await call('Bearer s')).json()).toEqual({ ok: true, deleted: 1 })
    expect([...rows.keys()]).toEqual(['active'])
  })
})

describe('cards', () => {
  const complete = { ...leak, slots: { ...leak.slots, location: '6000 Koper, Pristaniška 5' } }

  it('show at most three verified craftsmen: the same place first, then by rating', async () => {
    masters.mockResolvedValue([
      master('a', 'Ljubljana', 5), master('b', 'KOPER', 3), master('c', null, 4), master('d', 'Koper', 4), master('e', 'Celje', 0),
      master('f', 'Koper', 5, { is_verified: false }),
    ])
    say(complete)
    const { data } = await post({ message: 'Pušča cev' })
    expect(masters).toHaveBeenCalledWith(expect.objectContaining({ kategorija: 'vodovodna-dela' }))
    expect(cards(data).providers.providers.map((p: any) => p.id)).toEqual(['d', 'b', 'a'])
    expect(cards(data).providers.providers[0]).toEqual({ id: 'd', name: 'Mojster d', category: 'Vodovodna dela', city: 'Koper', rating: 4 })
    expect(data.reply).not.toContain('nimamo dovolj')
  })

  it('show a verified craftsman whose profile is still empty', async () => {
    masters.mockResolvedValue([master('a', null, 0, { description: null })])
    say(complete)
    const { data } = await post({ message: 'Pušča cev' })
    expect(cards(data).providers.providers).toEqual([{ id: 'a', name: 'Mojster a', category: 'Vodovodna dela', city: null, rating: null }])
    expect(data.reply).not.toContain('nimamo dovolj')
  })

  it('no craftsmen: a warning instead of the card, once per job', async () => {
    const warning = 'Za to kategorijo trenutno nimamo dovolj mojstrov'
    say(complete)
    const { data } = await post({ message: 'Pušča cev' })
    expect(cards(data).providers).toBeUndefined()
    expect(data.reply).toContain(warning)
    expect((await post({ slot: { name: 'urgency', value: 'today' } })).data.reply).not.toContain(warning)
    expect((await post({ slot: { name: 'budget', value: 'no_limit' } })).data.reply).not.toContain(warning)
    say(complete)
    expect((await post({ message: 'Pušča še ena cev' })).data.reply).toContain(warning)
    expect((await post({ slot: { name: 'category', value: 'elektrika' } })).data.reply).toContain(warning)
  })

  it('the rate is marked as indicative, and left out for a category without a rule', async () => {
    say(complete)
    const { price } = cards((await post({ message: 'Pušča cev' })).data)
    expect(price).toEqual({ type: 'price', label: 'Okvirna urna postavka', range_min: 35, range_max: 65, currency: 'EUR', unit: 'hour', note: 'Okvirno, po internih pravilih – ne zavezuje.' })
    expect(`${price.label} ${price.note}`).not.toMatch(/cena|strošek/i)

    say({ topic: 'new_job', slots: { category: 'vrtnarstvo', description: 'Košnja' } })
    const { data } = await post({ message: 'Košnja trave' })
    expect(cards(data).summary.slots.category).toBe('Vrtnarstvo')
    expect(cards(data).price).toBeUndefined()
  })
})

describe('cache', () => {
  const all = { ...leak, slots: { ...leak.slots, location: 'Koper', urgency: 'today', budget: 'no_limit' } }
  const question = { message: 'Kaj naj pripravim?' }

  it('answers from the cache only for the same session, text and slots', async () => {
    say(all); await post({ message: 'Pušča cev' })
    say({}); expect((await post(question)).data.meta.cached).toBe(false)
    const again = await post(question)
    expect(again.data.meta.cached).toBe(true)
    expect(cards(again.data).summary.slots.location).toBe('Koper')
    expect(create).toHaveBeenCalledTimes(2)

    say({}); expect((await post({ message: 'Kdaj pridejo?' })).data.meta.cached).toBe(false)
    await post({ slot: { name: 'urgency', value: 'not_urgent' } })
    say({}); expect((await post(question)).data.meta.cached).toBe(false)

    cookie = ''
    say(all); expect((await post(question)).data.meta.cached).toBe(false)
    expect(create).toHaveBeenCalledTimes(5)
  })

  it('does not keep an answer that waits for a detail, a fallback or a limit', async () => {
    say(leak); await post({ message: 'Pušča cev' })
    create.mockResolvedValue({ content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
    const { data } = await post({ message: 'Še nekaj' })
    // Submitting stays possible, with what is already known.
    expect(data.actions).toEqual([expect.objectContaining({ type: 'submit_inquiry', payload: expect.objectContaining({ description: 'Pušča cev pod umivalnikom' }) })])
    expect(cache.size).toBe(0)
  })
})

it('a question that is not about a job is answered without asking for details', async () => {
  say({ topic: 'other', reply: 'LiftGO povezuje naročnike in mojstre.', actions: [{ type: 'contact_human', suggestion: '' }] })
  const { data } = await post({ message: 'Kdo ste?' })
  expect(data.reply).toBe('LiftGO povezuje naročnike in mojstre.')
  expect(types(data)).toEqual(['contact_human'])
  expect(data.cards).toEqual([])
})
