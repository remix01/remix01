/** @jest-environment node */
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key'
process.env.APP_BASE_URL = 'https://liftgo.net'

const ID = '11111111-1111-4111-8111-111111111111'
const EMAIL = 'gost@example.com'
const mockRpc = jest.fn()
const mockSend = jest.fn()
const mockLog = jest.fn()
let row: Record<string, unknown> | null
let profile: { email: string } | null
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    rpc: (...a: any[]) => mockRpc(...a),
    from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === 'profiles' ? profile : row, error: null }) }) }) }),
  },
}))
jest.mock('@/lib/resend', () => ({
  getResendClient: () => ({ emails: { send: (...a: any[]) => mockSend(...a) } }),
  getDefaultFrom: () => 'LiftGO <noreply@liftgo.net>',
  resolveEmailRecipients: (to: string) => ({ to: [to] }),
}))
jest.mock('@/lib/email/email-logs', () => ({ writeEmailLog: (p: unknown) => mockLog(p) }))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/v1/inquiry-extension/route'
import { createGuestToken } from '@/lib/guest-inquiry/link'
import { extendInquiry, getInquiryToExtend, sendExpiryNotices } from '@/lib/inquiry-expiry'

const names = () => mockRpc.mock.calls.map(([name]) => name)

beforeEach(() => {
  process.env.INQUIRY_EXPIRY_NOTICES_ENABLED = 'true'
  row = { id: ID, title: 'Pipa', status: 'odprto', stranka_email: EMAIL, narocnik_id: null }
  profile = null
  mockLog.mockReset()
  mockSend.mockReset().mockResolvedValue({ data: { id: 'm1' }, error: null })
  mockRpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === 'inquiries_to_notify' ? [{ inquiry_id: ID, title: 'Pipa <b>', email: EMAIL, counted_from: '2026-12-01' }] : true, error: null }))
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('notice', () => {
  it.each([undefined, '1', 'false'])('is not sent when the switch is %j', async (value) => {
    if (value === undefined) delete process.env.INQUIRY_EXPIRY_NOTICES_ENABLED
    else process.env.INQUIRY_EXPIRY_NOTICES_ENABLED = value
    expect(await sendExpiryNotices()).toEqual({ enabled: false, due: 1, sent: 0, failed: 0 })
    expect(mockSend).not.toHaveBeenCalled()
    expect(names()).toEqual(['inquiries_to_notify'])
  })

  it('has a link that extends this inquiry, and is recorded after it is sent', async () => {
    expect(await sendExpiryNotices()).toEqual({ enabled: true, due: 1, sent: 1, failed: 0 })
    const { html } = mockSend.mock.calls[0][0]
    expect(html).toContain('Pipa &lt;b&gt;')
    const token = /inquiry-extension\?t=([^"]+)"/.exec(html)![1]
    expect(await getInquiryToExtend(token)).toEqual({ id: ID, title: 'Pipa', open: true })
    expect(names()).toEqual(['inquiries_to_notify', 'record_expiry_notice'])
    // The database looks up the delivery of this e-mail
    expect(mockRpc).toHaveBeenCalledWith('record_expiry_notice', { p_inquiry_id: ID, p_email_id: 'm1' })
  })

  it('that failed is not recorded, so the inquiry is not cancelled', async () => {
    mockSend.mockResolvedValue({ data: null, error: { message: 'down' } })
    expect(await sendExpiryNotices()).toEqual({ enabled: true, due: 1, sent: 0, failed: 1 })
    expect(names()).toEqual(['inquiries_to_notify'])
  })
})

describe('extension', () => {
  const token = () => createGuestToken(ID, EMAIL, new Date())

  it('works for a guest and for a customer with an account', async () => {
    expect(await extendInquiry(token())).toBe(true)
    row = { ...row, stranka_email: null, narocnik_id: 'u1' }
    profile = { email: EMAIL }
    expect(await extendInquiry(token())).toBe(true)
    expect(mockRpc).toHaveBeenCalledWith('extend_inquiry', { p_inquiry_id: ID })
  })

  it('is refused for a foreign, changed or missing link and for a closed inquiry', async () => {
    expect(await extendInquiry(createGuestToken(ID, 'drug@example.com', new Date()))).toBe(false)
    expect(await extendInquiry(token().slice(0, -3) + 'abc')).toBe(false)
    expect(await extendInquiry(undefined)).toBe(false)
    row = { ...row, status: 'preklicano' }
    expect(await extendInquiry(token())).toBe(false)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('opening the link changes nothing and hides the token', async () => {
    const response = await GET(new NextRequest(`https://liftgo.net/api/v1/inquiry-extension?t=${token()}`))
    expect(response.headers.get('location')).toBe('https://liftgo.net/podaljsanje-povprasevanja')
    expect(response.headers.get('set-cookie')).toMatch(/HttpOnly/i)
    expect(mockRpc).not.toHaveBeenCalled()
  })
})
