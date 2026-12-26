import { SUPPORTED_CONCIERGE_LANGUAGES } from '@/lib/ai/concierge-types'
import { ConciergeReplySchema } from '@/lib/ai/structured-output'
import { DAILY_LIMIT_REPLY, FALLBACK_REPLY, fixedAnswer, parseConciergeOutput, TOO_FAST_REPLY } from '@/lib/concierge/reply'

const full = { reply: 'Živjo', actions: [{ type: 'ask_more', label: 'Kraj:', payload: { text: 'Kraj:' } }], canSubmitInquiry: true, meta: { cached: false, request_id: 'r' } }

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
      expect(parseConciergeOutput({ reply, actions: [] }, language)).toEqual({ reply, actions })
    }
  }
})

it.each(['Cena je 20 €/uro ali 80 €/dan.', 'Mojster/obrtnik pride v 24/7 izmeni.', 'Pišite na info@liftgo.net.'])('keeps ordinary text: %s', (reply) => {
  expect(parseConciergeOutput({ reply, actions: [] }, 'sl')?.reply).toBe(reply)
})

it.each(['Glej /mojstri', 'https://x.si', 'usedAgents: work_description', '(/#oddaj)'])('refuses internal text: %s', (reply) => {
  expect(parseConciergeOutput({ reply, actions: [] }, 'sl')).toBeNull()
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
  }, 'sl')
  expect(answer?.actions).toEqual([
    { type: 'open_form', label: 'Odpri obrazec' },
    { type: 'ask_more', label: 'Kraj:', payload: { text: 'Kraj:' } },
  ])
})
