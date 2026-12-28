jest.mock('@/lib/ai/providers', () => ({ chat: jest.fn(), calculateCost: jest.fn(() => 0) }))
jest.mock('@/lib/env', () => ({ ...jest.requireActual('@/lib/env'), hasOpenAI: () => true }))

import { chat } from '@/lib/ai/providers'
import { callLLM, LLMPoolError, type PoolResult, type ProviderMap } from '@/lib/llm/pool'

const messages = [{ role: 'user' as const, content: 'Pušča cev' }]
const answer = (provider: PoolResult['provider'], content = 'ok'): PoolResult => ({
  content,
  provider,
  model: 'mock',
  usage: { inputTokens: 1, outputTokens: 1 },
  costUsd: 0,
})
const up = (call: jest.Mock) => ({ available: () => true, call })

describe('callLLM', () => {
  beforeEach(() => {
    process.env.LLM_PROVIDER_ORDER = 'anthropic,openai,ollama'
    jest.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    delete process.env.LLM_PROVIDER_ORDER
    jest.restoreAllMocks()
  })

  describe('answers and limits', () => {
    const paid = (provider: PoolResult['provider'], content: string, costUsd: number) =>
      up(jest.fn().mockResolvedValue({ ...answer(provider, content), costUsd }))

    it('moves on when validate refuses the answer, and adds up what both cost', async () => {
      const spent = { inputTokens: 0, outputTokens: 0, costUsd: 0 }
      const providers: ProviderMap = { anthropic: paid('anthropic', 'no json', 0.02), openai: paid('openai', '{}', 0.01) }
      const result = await callLLM(messages, { validate: (c) => c === '{}', spent }, providers)
      expect(result.provider).toBe('openai')
      expect(spent).toEqual({ inputTokens: 2, outputTokens: 2, costUsd: 0.03 })
    })

    it('skips a provider that could exceed the rest of the limit and tries a cheaper one', async () => {
      const providers: ProviderMap = {
        anthropic: { ...paid('anthropic', 'no json', 0.02), maxCost: () => 0.05 },
        openai: { ...paid('openai', '{}', 0.01), maxCost: () => 0.04 },
        ollama: { ...paid('ollama', '{}', 0), maxCost: () => 0 },
      }
      const result = await callLLM(messages, { validate: (c) => c === '{}', maxCostUsd: 0.05 }, providers)
      expect(result.provider).toBe('ollama')
      expect(providers.openai!.call).not.toHaveBeenCalled()
    })

    it('counts a cut-off call at its full cost, also when the shared time runs out', async () => {
      const spent = { inputTokens: 0, outputTokens: 0, costUsd: 0 }
      const openai = jest.fn()
      const providers: ProviderMap = {
        anthropic: { ...up(jest.fn(() => new Promise(() => {}))), maxCost: () => 0.05 },
        openai: up(openai),
      }
      await expect(callLLM(messages, { maxCostUsd: 1, spent, signal: AbortSignal.timeout(20) }, providers)).rejects.toThrow()
      expect(openai).not.toHaveBeenCalled()
      expect(spent.costUsd).toBe(0.05)
    })

    it('leaves out providers that were already asked', async () => {
      const providers: ProviderMap = { anthropic: paid('anthropic', 'a', 0), openai: paid('openai', 'b', 0) }
      expect((await callLLM(messages, { exclude: ['anthropic'] }, providers)).provider).toBe('openai')
    })
  })

  it('uses the first provider when it works', async () => {
    const openai = jest.fn()
    const providers: ProviderMap = {
      anthropic: up(jest.fn().mockResolvedValue(answer('anthropic'))),
      openai: up(openai),
    }
    expect((await callLLM(messages, {}, providers)).provider).toBe('anthropic')
    expect(openai).not.toHaveBeenCalled()
  })

  it.each([
    ['throws', () => Promise.reject(new Error('529'))],
    ['answers with nothing', () => Promise.resolve(answer('anthropic', ' '))],
    ['hangs', () => new Promise(() => {})],
  ])('switches to the next provider when the first %s', async (_name, first) => {
    const providers: ProviderMap = {
      anthropic: up(jest.fn(first)),
      openai: up(jest.fn().mockResolvedValue(answer('openai'))),
    }
    expect((await callLLM(messages, { timeoutMs: 20 }, providers)).provider).toBe('openai')
  })

  it('cancels a timed-out call before starting the next provider', async () => {
    let first: AbortSignal | undefined
    const providers: ProviderMap = {
      anthropic: up(jest.fn((_m, { signal }) => { first = signal; return new Promise(() => {}) })),
      openai: up(jest.fn(async () => {
        expect(first!.aborted).toBe(true)
        return answer('openai')
      })),
    }
    expect((await callLLM(messages, { timeoutMs: 20 }, providers)).provider).toBe('openai')
  })

  it('stops without trying the next provider when the caller aborts', async () => {
    const caller = new AbortController()
    const openai = jest.fn()
    const providers: ProviderMap = {
      anthropic: up(jest.fn(() => { caller.abort(new Error('caller gone')); return new Promise(() => {}) })),
      openai: up(openai),
    }
    await expect(callLLM(messages, { signal: caller.signal }, providers)).rejects.toThrow('caller gone')
    expect(openai).not.toHaveBeenCalled()
  })

  it('passes the attempt signal to the shared chat client', async () => {
    process.env.LLM_PROVIDER_ORDER = 'openai'
    ;(chat as jest.Mock).mockResolvedValue(answer('openai'))
    await callLLM(messages, {})
    expect((chat as jest.Mock).mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('follows LLM_PROVIDER_ORDER and skips unknown and unconfigured providers', async () => {
    process.env.LLM_PROVIDER_ORDER = 'constructor, nope, openai, anthropic'
    const openai = jest.fn()
    const providers: ProviderMap = {
      openai: { available: () => false, call: openai },
      anthropic: up(jest.fn().mockResolvedValue(answer('anthropic'))),
    }
    expect((await callLLM(messages, {}, providers)).provider).toBe('anthropic')
    expect(openai).not.toHaveBeenCalled()
  })

  it('throws a catchable error listing the failures when all fail', async () => {
    const providers: ProviderMap = {
      anthropic: up(jest.fn().mockRejectedValue(new Error('a'))),
      openai: up(jest.fn().mockRejectedValue(new Error('b'))),
    }
    const error = await callLLM(messages, {}, providers).catch((e) => e)
    expect(error).toBeInstanceOf(LLMPoolError)
    expect(error.failures.map((f: { provider: string }) => f.provider)).toEqual(['anthropic', 'openai'])
  })
})
