const mockSend = jest.fn()
jest.mock('resend', () => ({ Resend: class { emails = { send: (...a: any[]) => mockSend(...a) } } }))
jest.mock('@/lib/env', () => ({
  env: { RESEND_API_KEY: 'key', EMAIL_ALLOWED_RECIPIENTS: '', EMAIL_DEV_REDIRECT_TO: '', get EMAIL_FROM() { return process.env.TEST_FROM ?? '' } },
}))
jest.mock('@/lib/services/canonicalWriteGateway', () => ({ canonicalWriteGateway: {} }))
const mockInquiry = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => mockInquiry() }) }) }) },
}))

import { handleEmailJob } from '@/lib/jobs/workers/emailWorker'

const job = (data: Record<string, unknown>) => handleEmailJob({ type: 'sendEmail', data } as any)
const match = { to: 'mojster@example.com', template: 'marketplace_match_new_request', povprasevanjeId: 'p1', category: 'Vodovodna dela' }
const saved = { ...process.env }

beforeEach(() => {
  mockSend.mockReset().mockResolvedValue({ data: { id: 'm1' }, error: null })
  mockInquiry.mockReset().mockResolvedValue({ data: { status: 'odprto' }, error: null })
  delete process.env.FROM_EMAIL
  delete process.env.EMAIL_PROVIDER
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => { process.env = { ...saved }; jest.restoreAllMocks() })

describe('sender address', () => {
  it.each([
    'noreply@liftgo.net',
    'noreply@liftgo.net\n',
    'LiftGO <noreply@liftgo.net>',
    'LiftGO <noreply@liftgo.net>\n',
    '"noreply@liftgo.net"',
    '"LiftGO <noreply@liftgo.net>"',
    'LiftGO',
    '',
  ])('is valid when the setting is %j', async (from) => {
    process.env.TEST_FROM = from
    await job(match)
    expect(mockSend.mock.calls[0][0].from).toBe('LiftGO <noreply@liftgo.net>')
  })
})

describe('reminder to the craftsman', () => {
  const reminder = { ...match, customData: { reminder: '24h' } }

  it('is sent while the inquiry is open', async () => {
    await job(reminder)
    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it.each(['preklicano', 'zakljuceno', 'dodeljeno', 'v_teku'])('is not sent when the inquiry is %s', async (status) => {
    mockInquiry.mockResolvedValue({ data: { status }, error: null })
    await job(reminder)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('is not sent when the inquiry no longer exists', async () => {
    mockInquiry.mockResolvedValue({ data: null, error: null })
    await job(reminder)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('is tried again when the status cannot be read', async () => {
    mockInquiry.mockResolvedValue({ data: null, error: { message: 'down' } })
    await expect(job(reminder)).rejects.toThrow('status check failed')
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('does not hold back the first message', async () => {
    await job(match)
    expect(mockInquiry).not.toHaveBeenCalled()
    expect(mockSend).toHaveBeenCalledTimes(1)
  })
})

it('tells the administrator what was asked and by whom, escaped', async () => {
  await job({ to: 'admin@example.com', template: 'inquiry_admin_notification', povprasevanjeId: 'p1', title: 'Pipa <b>', category: 'Vodovodna dela', location: 'Kranj', stranka_email: 'stranka@example.com' })
  const mail = mockSend.mock.calls[0][0]
  expect(mail.to).toEqual(['admin@example.com'])
  expect(mail.subject).toContain('Novo povpraševanje: Pipa')
  for (const text of ['Pipa &lt;b&gt;', 'Vodovodna dela', 'Kranj', 'stranka@example.com']) expect(mail.html).toContain(text)
})
