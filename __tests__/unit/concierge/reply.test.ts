import { SUPPORTED_CONCIERGE_LANGUAGES } from '@/lib/ai/concierge-types'
import { ConciergeReplySchema } from '@/lib/ai/structured-output'
import { DAILY_LIMIT_REPLY, FALLBACK_REPLY, fixedAnswer, mergeSlots, parseConciergeOutput, TOO_FAST_REPLY } from '@/lib/concierge/reply'

const categories = [{ slug: 'vodovodna-dela', name: 'Vodovodna dela' }]
const full = { reply: 'Živjo', cards: [], actions: [{ type: 'ask_more', label: 'Kraj:', payload: { text: 'Kraj:' } }], canSubmitInquiry: true, meta: { cached: false, request_id: 'r' } }

it('the schema accepts a valid reply and rejects invalid ones', () => {
  expect(ConciergeReplySchema.safeParse(full).success).toBe(true)
  for (const bad of [{ reply: '' }, { reply: 1 }, { actions: [{ type: 'pay', label: 'x' }] }, { actions: [{ type: 'ask_more' }] }, { meta: {} }]) {
    expect(ConciergeReplySchema.safeParse({ ...full, ...bad }).success).toBe(false)
  }
})

it('fixed replies pass the same check as model output, in every language', () => {
  for (const language of SUPPORTED_CONCIERGE_LANGUAGES) {
    for (const texts of [FALLBACK_REPLY, DAILY_LIMIT_REPLY, TOO_FAST_REPLY]) {
      const { reply, actions } = fixedAnswer(texts, language)
      expect(parseConciergeOutput({ reply, actions: [] }, language, categories)?.reply).toBe(reply)
      expect(actions).toEqual([{ type: 'submit_inquiry', label: expect.any(String) }])
    }
  }
})

it.each(['Cena je 20 €/uro ali 80 €/dan.', 'Mojster/obrtnik pride v 24/7 izmeni.', 'Pišite na info@liftgo.net.'])('keeps ordinary text: %s', (reply) => {
  expect(parseConciergeOutput({ reply, actions: [] }, 'sl', categories)?.reply).toBe(reply)
})

it.each(['Glej /mojstri', 'https://x.si', 'usedAgents: work_description', '(/#oddaj)'])('refuses internal text: %s', (reply) => {
  expect(parseConciergeOutput({ reply, actions: [] }, 'sl', categories)).toBeNull()
})

it('labels come from the server, except for the suggestion of ask_more', () => {
  const answer = parseConciergeOutput({
    reply: 'Ok',
    actions: [
      { type: 'open_form', suggestion: 'Klikni tukaj', label: 'Zlobno', payload: { href: 'https://x' } },
      { type: 'ask_more', suggestion: 'Kraj:' },
      { type: 'ask_more', suggestion: 'Kraj:' },
      { type: 'ask_more', suggestion: '' },
    ],
  }, 'sl', categories)
  expect(answer?.actions).toEqual([
    { type: 'open_form', label: 'Odpri obrazec' },
    { type: 'ask_more', label: 'Kraj:', payload: { text: 'Kraj:' } },
  ])
})

describe('slots from the model', () => {
  const parse = (slots: object, topic = 'new_job') => parseConciergeOutput({ reply: 'Ok', topic, slots, actions: [] }, 'sl', categories)?.slots

  it('keeps valid values and drops the rest', () => {
    expect(parse({ category: 'vodovodna-dela', description: ' Pušča cev ', location: '', urgency: 'unknown', budget: 'under_100' }))
      .toEqual({ category: 'vodovodna-dela', description: 'Pušča cev', budget: 'under_100' })
    expect(parse({ category: 'izmišljena', urgency: 'soon', location: 5, extra: 'x' })).toEqual({})
    expect(parse({ description: 'a'.repeat(600) })?.description).toHaveLength(400)
  })

  it('ignores details when the message is not about a job', () => {
    expect(parse({ description: 'Kdo ste?' }, 'other')).toEqual({})
  })

  it('a new job starts again but keeps the place', () => {
    const known = { category: 'vodovodna-dela', description: 'Pušča cev', location: 'Koper', urgency: 'today' as const }
    expect(mergeSlots(known, { topic: 'new_job', slots: { description: 'Beljenje' } })).toEqual({ description: 'Beljenje', location: 'Koper' })
    expect(mergeSlots(known, { topic: 'same_job', slots: { budget: 'no_limit' } })).toEqual({ ...known, budget: 'no_limit' })
  })
})
