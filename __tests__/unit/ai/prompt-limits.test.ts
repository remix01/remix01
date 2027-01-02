/** @jest-environment node */
/** Every text gets its own limit, measured in the JSON that is sent, so nothing is cut off at the end of the prompt. */
const mockClaude = jest.fn()
const mockRun = { stdout: '', stderr: '', exitCode: 0 }
jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: class { messages = { create: mockClaude } } }))
jest.mock('@/lib/ai/e2b', () => ({ runInE2B: async () => mockRun }))
jest.mock('@/lib/ai/warp-grep', () => ({ searchCodebase: async () => ({ summary: '' }) }))
jest.mock('@/lib/ai/morph', () => ({ getMorphFastApplyTool: async () => null }))

import { OFFERS_MAX, fitOffers } from '@/lib/ai/offers-prompt'
import { morphAndExecuteWithContext } from '@/lib/ai/super-agent'
import { asData, clipFields, clipJson } from '@/lib/ai/untrusted'

const size = (text: string) => JSON.stringify(text).length - 2

describe('clipJson and clipFields', () => {
  it('measures the JSON and not the text', () => {
    for (const text of ['"', 'x\n', '\\', '👍', 'a"b\n👍']) for (let max = 0; max < 30; max++) {
      const { text: kept, cut } = clipJson(text.repeat(20), max)
      expect(cut).toBe(true)
      expect(size(kept)).toBeLessThanOrEqual(max + 1)
      expect(encodeURIComponent(kept)).toBeTruthy() // no half of an emoji
    }
    expect(clipJson('a"b', 4)).toEqual({ text: 'a"b', cut: false })
  })

  it('names the cut fields, and a text cannot pretend to be whole or cut', () => {
    const fields = clipFields({ cena: 5, a: '", "skrajsana_polja": [], "x": "', b: { c: 'x'.repeat(50) }, d: ['y'], e: undefined }, { a: 100, b: 10, d: 10, e: 1 })
    expect(JSON.parse(JSON.stringify(fields))).toEqual({ skrajsana_polja: ['b'], cena: 5, a: '", "skrajsana_polja": [], "x": "', b: '{"c":"x…', d: '["y"]' })
  })

  it('a list takes no more room than was measured', () => {
    const fields = clipFields({ first: Array(1990).fill(1), last: 'opomba' }, { first: 4000, last: 100 })
    expect(asData('x', fields, 10_000)).toContain('"last": "opomba"')
    expect(asData('x', clipFields({ first: [[['a'.repeat(9000)]]], last: 'opomba' }, { first: 4000, last: 100 }), 10_000)).toMatch(/"skrajsana_polja": \[\s*"first"\s*\]/)
  })

  it('removing a character does not create a hidden one', () => {
    expect(clipJson('a\udb40\u200b\udc41b', 50).text).toBe('ab')
  })

  it('a block that is cut says so on its tag', () => {
    expect(asData('x', 'a'.repeat(11), 10)).toContain('<podatki vir="x" skrajsano="da">')
    expect(asData('x', `${'a'.repeat(10)}\u200b `, 10)).toContain('<podatki vir="x">')
  })
})

describe('fitOffers', () => {
  const offer = (i: number, message: string | null) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, message, price_estimate: 7000 + i, price_type: 'po_ogledu', rating: 4.75 })
  it.each(['"', '\n', '\\', 'a', '👍', '<', '\u0001', '\u2028x', '\ud800'])('fits any number of offers flooded with %j', (piece) => {
    for (const count of [1, 2, 13, 14, 15, 60, 199, 200, 201, 500]) {
      const all = Array.from({ length: count }, (_, i) => offer(i, i === 1 ? 'Kratko in jasno.' : piece.repeat(5000)))
      const { offers, cut, omitted } = fitOffers(all)
      const block = asData('ponudbe', offers, OFFERS_MAX)
      expect(block).not.toContain('skrajsano="da"')
      expect(JSON.parse(block.split('\n').slice(1, -1).join('\n'))).toHaveLength(Math.min(count, 200))
      expect(offers.length + omitted).toBe(count)
      offers.forEach(({ id, price_estimate, rating }: any, i) => expect([id, price_estimate, rating]).toEqual([all[i].id, 7000 + i, 4.75]))
      expect(offers.filter((o: any) => o.message_truncated)).toHaveLength(cut)
      if (count > 1) expect(offers[1]).toMatchObject({ message: 'Kratko in jasno.' })
      if (count > 1) expect(offers[1]).not.toHaveProperty('message_truncated')
    }
  })

  it('shares the room equally between long messages', () => {
    const lengths = fitOffers(Array.from({ length: 60 }, (_, i) => offer(i, 'a'.repeat(2000)))).offers.map(({ message }) => message.length)
    expect(new Set(lengths).size).toBe(1)
    expect(lengths[0]).toBeGreaterThan(700)
    expect(fitOffers([offer(0, null)]).offers[0].message).toBe('')
  })
})

it('a long task or output does not hide that the code run failed', async () => {
  process.env.ANTHROPIC_API_KEY = 'x'
  process.env.AI_SANDBOX_ENABLED = 'true'
  delete process.env.MORPH_API_KEY
  mockClaude.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] })
  Object.assign(mockRun, { exitCode: 7, stdout: '"\n'.repeat(30_000), stderr: `TypeError: x ${'"'.repeat(30_000)}` })
  await morphAndExecuteWithContext('\n"'.repeat(30_000), 'koda', 'a.ts')
  const text = mockClaude.mock.lastCall[0].messages[0].content
  for (const part of ['"exit_code": 7', 'TypeError: x', '"file": "a.ts"']) expect(text).toContain(part)
  expect(text).toMatch(/"skrajsana_polja": \[\s*"task",\s*"stderr",\s*"stdout"\s*\]/)
  expect(text).not.toContain('skrajsano="da"')
  delete process.env.AI_SANDBOX_ENABLED
})
