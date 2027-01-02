/** @jest-environment node */
/** LLM_ROUTER_ENABLED through paidBy(), the way the routes use it. Only the network and the database are mocked. */
const realFetch = global.fetch
const mockRpc = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { rpc: (...args: unknown[]) => mockRpc(...args) } }))
jest.mock('@/lib/env', () => { const real = jest.requireActual('@/lib/env'); return { ...real, env: { ...real.env, OPENAI_API_KEY: 'test-key' } } })

import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import Anthropic, { APIConnectionTimeoutError, APIError, APIUserAbortError } from '@anthropic-ai/sdk'
import { paidBy, type Payer } from '@/lib/ai/budget'
import { env } from '@/lib/env'
import { isPaused, reportOutcome, servedModel, toOpenAIRequest } from '@/lib/llm/router'
import { AIQuotaExhaustedError, isUnbilled } from '@/lib/rate-limit/ai-quota'

const USER: Payer = { userId: '11111111-1111-4111-8111-111111111111' }
const params = { model: 'claude-sonnet-4-6', max_tokens: 100, system: 'Si pomočnik.', messages: [{ role: 'user' as const, content: 'Pušča cev' }] }
const create = jest.fn()
const fetchMock = jest.fn()
const ask = (options?: object, payer = USER, request: object = params) =>
  paidBy(payer, { messages: { create } } as any).messages.create(request as any, options)
const failure = (status: number, message = 'no') => APIError.generate(status, { error: { message } }, message, new Headers({ 'retry-after-ms': '0' }))
const claudeSays = (text: string, stop_reason = 'end_turn') => ({ model: params.model, content: [{ type: 'text', text }], stop_reason, usage: { input_tokens: 10, output_tokens: 5 } })
const openaiSays = (message: object, finish_reason = 'stop') => ({ ok: true, json: async () => ({ id: 'x', choices: [{ message, finish_reason }], usage: { prompt_tokens: 1000, completion_tokens: 200 } }) })
const settled = () => mockRpc.mock.calls.filter(([fn]) => fn === 'settle_ai_budget').map(([, a]) => a.p_actual_cost)
const reserved = () => mockRpc.mock.calls.filter(([fn]) => fn === 'reserve_ai_budget').map(([, a]) => a)
const text = (answer: any) => answer.content.map((b: any) => b.text).join('')

beforeEach(() => {
  process.env.LLM_ROUTER_ENABLED = 'true'
  process.env.AI_BUDGET_MODE = 'enforce'
  reportOutcome('anthropic', true)
  reportOutcome('openai', true)
  mockRpc.mockReset().mockResolvedValue({ data: null, error: null })
  create.mockReset().mockResolvedValue(claudeSays('od Clauda'))
  global.fetch = fetchMock.mockReset().mockResolvedValue(openaiSays({ content: 'od OpenAI' }))
  for (const level of ['warn', 'error', 'info'] as const) jest.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => { delete process.env.LLM_ROUTER_ENABLED; delete process.env.AI_BUDGET_MODE; env.OPENAI_API_KEY = 'test-key' })

describe('who answers', () => {
  it('Claude, when it can; OpenAI is not asked', async () => {
    expect(text(await ask())).toBe('od Clauda')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(create.mock.calls[0][1]).toMatchObject({ maxRetries: 0, timeout: 30_000 })
  })
  it.each([
    ['529', failure(529)], ['500', failure(500)], ['429', failure(429)], ['401', failure(401)], ['a retired model', failure(404)],
    ['a timeout', new APIConnectionTimeoutError()], ['no credit', failure(400, 'Your credit balance is too low')],
  ])('OpenAI after %s, asked once', async (_name, error) => {
    create.mockRejectedValue(error)
    const answer = await ask()
    expect(text(answer)).toBe('od OpenAI')
    expect(servedModel(answer, params.model)).toBe('gpt-6-luna')
    expect(create).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('OpenAI after an empty answer', async () => {
    create.mockResolvedValue(claudeSays('  '))
    expect(text(await ask())).toBe('od OpenAI')
  })
  it('nobody else after a refusal: it is an answer', async () => {
    create.mockResolvedValue({ ...claudeSays('', 'refusal'), content: [] })
    expect((await ask()).stop_reason).toBe('refusal')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it.each([[400], [413], [422]])('nobody else after %i: the request is at fault', async (status) => {
    const error = failure(status)
    create.mockRejectedValue(error)
    await expect(ask()).rejects.toBe(error)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(isPaused('anthropic')).toBe(false)
  })
  it('nobody else after the caller has left', async () => {
    const controller = new AbortController()
    create.mockImplementation(async () => { controller.abort(); throw new APIUserAbortError() })
    await expect(ask({ signal: controller.signal })).rejects.toBeInstanceOf(APIUserAbortError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it.each([
    ['the flag is off', () => { delete process.env.LLM_ROUTER_ENABLED }, USER, params],
    ['there is no key', () => { env.OPENAI_API_KEY = '' }, USER, params],
    ['a job asks', () => {}, { job: 'lead-evaluation' } as Payer, params],
    ['OpenAI cannot take the request', () => {}, USER, { ...params, tools: [{ type: 'web_search_20250305', name: 'web_search' }] }],
  ])('only Claude, with its own repeats, when %s', async (_name, prepare, payer, request) => {
    prepare()
    const error = failure(529)
    create.mockRejectedValue(error)
    await expect(ask(undefined, payer, request)).rejects.toBe(error)
    expect(create.mock.calls).toEqual(Array(3).fill([request, { maxRetries: 0 }])) // the budget counts every attempt
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('money', () => {
  it('reserves both attempts from the same user and settles each at its own price', async () => {
    create.mockRejectedValue(failure(529))
    await ask()
    expect(reserved().map((r) => [r.p_user_id, r.p_model])).toEqual([[USER.userId, 'claude-sonnet-4-6'], [USER.userId, 'gpt-6-luna']])
    // 529 without a repeat did not run; 1000 and 200 tokens of gpt-6-luna
    expect(settled()).toEqual([0, 0.0002])
  })
  it('charges the whole reservation of an attempt with an unclear outcome', async () => {
    create.mockRejectedValue(new APIConnectionTimeoutError())
    await ask()
    expect(settled()).toEqual([reserved()[0].p_max_cost, 0.0002])
  })
  it('asks nobody when the budget is used up', async () => {
    mockRpc.mockResolvedValue({ data: 'users/day', error: null })
    await expect(ask()).rejects.toBeInstanceOf(AIQuotaExhaustedError)
    expect(create).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('does not ask OpenAI when the budget ends between the attempts', async () => {
    create.mockRejectedValue(failure(529))
    mockRpc.mockImplementation(async (_fn, args) => ({ data: args.p_model === 'gpt-6-luna' ? 'users/day' : null, error: null }))
    await expect(ask()).rejects.toBeInstanceOf(AIQuotaExhaustedError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('when both fail', () => {
  it('reports the error of Claude, which the routes know', async () => {
    const error = failure(500)
    create.mockRejectedValue(error)
    fetchMock.mockResolvedValue({ ok: false, status: 500 })
    await expect(ask()).rejects.toBe(error)
  })
  it.each([[429, true], [500, false]])('OpenAI %i: the place in the quota is given back: %s', async (status, back) => {
    create.mockRejectedValue(failure(401))
    fetchMock.mockResolvedValue({ ok: false, status })
    expect(isUnbilled(await ask().catch((e) => e), { mayHaveRetried: true })).toBe(back)
  })
})

describe('an overload of Claude, then OpenAI fails', () => {
  it.each([[429, 401, true], [529, 429, true], [529, 500, false]])('Claude %i, OpenAI %i: given back: %s', async (claude, openai, back) => {
    create.mockRejectedValue(failure(claude))
    fetchMock.mockResolvedValue({ ok: false, status: openai })
    expect(isUnbilled(await ask().catch((e) => e), { mayHaveRetried: true })).toBe(back)
  })
})

describe('the place in the quota after a paid first attempt', () => {
  const place = async () => isUnbilled(await ask().catch((e) => e), { mayHaveRetried: true })
  const endBudgetAt = (model: string) =>
    mockRpc.mockImplementation(async (_fn, args) => ({ data: args.p_model === model ? 'users/day' : null, error: null }))

  it.each([
    ['a timeout', () => create.mockRejectedValue(new APIConnectionTimeoutError()), false],
    ['an empty answer', () => create.mockResolvedValue(claudeSays(' ')), false],
    ['an overload, which is not billed', () => create.mockRejectedValue(failure(529)), true],
  ])('%s of Claude, then the budget ends: given back: %s', async (_name, prepare, back) => {
    prepare()
    endBudgetAt('gpt-6-luna')
    const error = await ask().catch((e) => e)
    expect(error).toBeInstanceOf(AIQuotaExhaustedError) // still 429 for the routes
    expect(isUnbilled(error, { mayHaveRetried: true })).toBe(back)
  })
  it.each([
    ['fails', () => fetchMock.mockRejectedValue(new Error('down')), false],
    ['sends nothing', () => fetchMock.mockResolvedValue(openaiSays({ content: '' })), false],
    ['refuses the key', () => fetchMock.mockResolvedValue({ ok: false, status: 401 }), true],
  ])('OpenAI is first and %s, then Claude answers 400', async (_name, prepare, back) => {
    for (let i = 0; i < 3; i++) reportOutcome('anthropic', false)
    prepare()
    create.mockRejectedValue(failure(400))
    expect(await place()).toBe(back)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('pause', () => {
  it('skips Claude after three failures, asks it again after a minute', async () => {
    const now = jest.spyOn(Date, 'now')
    create.mockRejectedValue(failure(529))
    for (let i = 0; i < 5; i++) await ask()
    expect(create).toHaveBeenCalledTimes(3)
    now.mockReturnValue(new Date().getTime() + 61_000)
    create.mockResolvedValue(claudeSays('spet tu'))
    expect(text(await ask())).toBe('spet tu')
    expect(isPaused('anthropic')).toBe(false)
    now.mockRestore()
  })
  it('one refused key is enough', async () => {
    create.mockRejectedValue(failure(401))
    await ask()
    expect(isPaused('anthropic')).toBe(true)
  })
  it('empty answers count as failures and do not erase earlier ones', async () => {
    create.mockRejectedValueOnce(failure(529)).mockRejectedValueOnce(failure(529)).mockResolvedValue(claudeSays(' '))
    for (let i = 0; i < 5; i++) expect(text(await ask())).toBe('od OpenAI')
    expect(create).toHaveBeenCalledTimes(3)
  })
  it('a paused Claude is still asked when OpenAI fails', async () => {
    for (let i = 0; i < 3; i++) reportOutcome('anthropic', false)
    fetchMock.mockRejectedValue(new Error('down'))
    expect(text(await ask())).toBe('od Clauda')
  })
})

describe('translation', () => {
  it('takes over a conversation with an image, tools and their results', () => {
    const request = toOpenAIRequest({
      ...params,
      tools: [{ name: 'najdi', description: 'Najde mojstra', input_schema: { type: 'object', properties: {} } }],
      messages: [
        { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }, { type: 'text', text: 'Kaj je to?' }] },
        { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'Iščem' }, { type: 'tool_use', id: 't1', name: 'najdi', input: { kraj: 'Koper' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '[]' }] },
      ],
    } as any)
    expect(request).toMatchObject({ model: 'gpt-6-luna', max_completion_tokens: 100, reasoning_effort: 'none' })
    expect(request!.messages).toEqual([
      { role: 'system', content: 'Si pomočnik.' },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }, { type: 'text', text: 'Kaj je to?' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Iščem' }], tool_calls: [{ id: 't1', type: 'function', function: { name: 'najdi', arguments: '{"kraj":"Koper"}' } }] },
      { role: 'tool', tool_call_id: 't1', content: '[]' },
    ])
    expect(request!.tools).toEqual([{ type: 'function', function: { name: 'najdi', description: 'Najde mojstra', parameters: { type: 'object', properties: {} } } }])
  })
  it('returns a tool call in the form of Claude', async () => {
    create.mockRejectedValue(failure(529))
    fetchMock.mockResolvedValue(openaiSays({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'najdi', arguments: '{"kraj":"Koper"}' } }] }, 'tool_calls'))
    expect(await ask()).toMatchObject({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'c1', name: 'najdi', input: { kraj: 'Koper' } }] })
  })
  it('never writes the question or the key to the log', async () => {
    create.mockRejectedValue(failure(500, 'Pušča cev'))
    fetchMock.mockResolvedValue({ ok: false, status: 400 })
    await ask().catch(() => {})
    const lines = JSON.stringify([...(console.warn as jest.Mock).mock.calls, ...(console.info as jest.Mock).mock.calls])
    expect(lines).not.toMatch(/Pušča|test-key/)
  })
})

describe('over HTTP, with the real client of Claude', () => {
  const servers: Server[] = []
  const serve = async (status: number, body: unknown, delayMs = 0) => {
    const seen: string[] = []
    const server = createServer((req, res) => {
      seen.push(req.url!)
      setTimeout(() => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)), delayMs)
    })
    servers.push(server)
    await new Promise<void>((done) => server.listen(0, done))
    return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
  }
  afterEach(() => { delete process.env.OPENAI_BASE_URL; servers.splice(0).forEach((s) => { s.closeAllConnections(); s.close() }) })

  it.each([['an overload', 529, 0], ['no answer in time', 200, 2000]])('switches after %s, one request to each', async (_name, status, delay) => {
    global.fetch = realFetch
    const claude = await serve(status, { error: { type: 'overloaded_error', message: 'busy' } }, delay)
    const openai = await serve(200, { id: 'x', choices: [{ message: { content: 'od OpenAI' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
    process.env.OPENAI_BASE_URL = openai.url
    const client = new Anthropic({ apiKey: 'x', baseURL: claude.url, fetch: realFetch })
    expect(text(await paidBy(USER, client).messages.create(params, { timeout: 300 }))).toBe('od OpenAI')
    expect([claude.seen, openai.seen]).toEqual([['/v1/messages'], ['/chat/completions']])
  })
})
