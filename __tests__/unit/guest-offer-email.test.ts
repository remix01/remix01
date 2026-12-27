import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key'
process.env.APP_BASE_URL = 'https://liftgo.net'

const ID = '11111111-1111-4111-8111-111111111111'
const mockSend = jest.fn()
const mockOffer = jest.fn()
const mockCreated = jest.fn()
const mockEnqueue = jest.fn()
const mockNotify = jest.fn()

jest.mock('resend', () => ({ Resend: class { emails = { send: (...a: any[]) => mockSend(...a) } } }))
jest.mock('@/lib/env', () => ({ env: { RESEND_API_KEY: 'key', EMAIL_ALLOWED_RECIPIENTS: '', EMAIL_DEV_REDIRECT_TO: '', EMAIL_FROM: '' } }))
jest.mock('@/lib/services/canonicalWriteGateway', () => ({ canonicalWriteGateway: {} }))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => mockOffer() }) }) }) },
}))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ from: () => ({ insert: () => ({ select: () => ({ maybeSingle: () => mockCreated() }) }) }) }),
}))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: (...a: any[]) => mockEnqueue(...a) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: (...a: any[]) => mockNotify(...a) }))

import { createPonudba } from '@/lib/dal/ponudbe'
import { isGuestTokenValid, readGuestToken } from '@/lib/guest-inquiry/link'
import { handleEmailJob } from '@/lib/jobs/workers/emailWorker'

const run = () => handleEmailJob({ type: 'sendEmail', data: { template: 'guest_offer_received', ponudbaId: 'o1' } } as any)
const offer = (inquiry = {}, own = {}) => ({
  data: {
    status: 'poslana', message: 'Pridem <b>jutri</b>', price_estimate: 120, created_at: new Date().toISOString(),
    obrtnik: { business_name: 'Vodovod & sin', profile: { full_name: 'Miha' } },
    povprasevanje: { id: ID, title: 'Pipa pušča', status: 'odprto', narocnik_id: null, stranka_email: 'gost@example.com', ...inquiry },
    ...own,
  },
  error: null,
})

beforeEach(() => {
  mockSend.mockReset().mockResolvedValue({ data: { id: 'm1' }, error: null })
  mockEnqueue.mockReset().mockResolvedValue('job')
  mockNotify.mockReset().mockResolvedValue(undefined)
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('email to the guest', () => {
  it('has the offer and a link that opens this inquiry', async () => {
    mockOffer.mockResolvedValue(offer())
    await run()
    const mail = mockSend.mock.calls[0][0]
    expect(mail.to).toEqual(['gost@example.com'])
    for (const text of ['Vodovod &amp; sin', 'Pridem &lt;b&gt;jutri&lt;/b&gt;', '€120', '30 dni']) expect(mail.html).toContain(text)
    const token = readGuestToken(/https:\/\/liftgo\.net\/api\/v1\/guest-inquiry\?t=([^"]+)"/.exec(mail.html)![1])!
    expect(token.inquiryId).toBe(ID)
    expect(isGuestTokenValid(token, 'gost@example.com')).toBe(true)
  })

  it('is the same when the job runs again', async () => {
    mockOffer.mockResolvedValue(offer({}, { created_at: new Date(Date.now() - 5000).toISOString() }))
    await run()
    await run()
    expect(mockSend.mock.calls[1]).toEqual(mockSend.mock.calls[0])
  })

  it.each([
    ['the inquiry has an account', offer({ narocnik_id: 'u1' })],
    ['the guest left no address', offer({ stranka_email: null })],
    ['the inquiry is cancelled', offer({ status: 'preklicano' })],
    ['the offer is withdrawn', offer({}, { status: 'umaknjena' })],
    ['the offer no longer exists', { data: null, error: null }],
  ])('is not sent when %s', async (_, result) => {
    mockOffer.mockResolvedValue(result)
    await run()
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('is tried again when the offer cannot be read', async () => {
    mockOffer.mockResolvedValue({ data: null, error: { message: 'down' } })
    await expect(run()).rejects.toThrow('Offer not read')
  })
})

it('no page saves an offer from the browser, where the guest would not be told', () => {
  const files = ['app', 'components', 'hooks'].flatMap((dir) =>
    (readdirSync(join(process.cwd(), dir), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => join(dir, f)))
  expect(files.filter((f) => /from\(['"]ponudbe['"]\)\s*\.(insert|upsert)\(/.test(readFileSync(join(process.cwd(), f), 'utf8')))).toEqual([])
})

describe('new offer', () => {
  const created = (narocnik_id: string | null) =>
    mockCreated.mockResolvedValue({ data: { id: 'o1', obrtnik_id: 'c1', obrtnik: { profile: { full_name: 'Miha' } }, povprasevanje: { id: ID, narocnik_id } }, error: null })

  it('queues the guest email without the address or the link', async () => {
    created(null)
    await createPonudba({} as any)
    expect(mockEnqueue.mock.calls).toEqual([['sendEmail', { template: 'guest_offer_received', ponudbaId: 'o1' }]])
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('is saved even when the queue fails', async () => {
    created(null)
    mockEnqueue.mockRejectedValue(new Error('down'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    expect((await createPonudba({} as any))?.id).toBe('o1')
  })

  it('leaves customers with an account as they were', async () => {
    created('u1')
    mockOffer.mockResolvedValue({ data: { stranka_email: 'ana@example.com' }, error: null })
    await createPonudba({} as any)
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockEnqueue.mock.calls.map(([, payload]) => payload.template)).toEqual(Array(3).fill('marketplace_offer_received'))
  })
})
