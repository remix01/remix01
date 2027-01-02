/** @jest-environment node */
const mockInsert = jest.fn()
const mockUpsert = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: () => ({ insert: (row: any) => mockInsert(row), upsert: (row: any) => mockUpsert(row) }) },
}))
jest.mock('@/lib/env', () => ({ env: {} }))

import { NextRequest } from 'next/server'
import { POST } from '@/app/api/webhooks/resend/route'
import { writeEmailLog } from '@/lib/email/email-logs'
import { inquiryTag } from '@/lib/email/inquiry-tag'

const INQUIRY = '11111111-2222-4333-8444-555555555555'
const EMAIL = '99999999-2222-4333-8444-555555555555'
const event = (tags?: unknown, type = 'email.delivered') =>
  POST(new NextRequest('http://localhost/api/webhooks/resend', {
    method: 'POST',
    body: JSON.stringify({ type, data: { email_id: EMAIL, to: ['gost@example.com'], tags } }),
  }))

beforeEach(() => {
  mockInsert.mockReset().mockResolvedValue({ error: null })
  mockUpsert.mockReset().mockResolvedValue({ error: null })
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

it('tags an email with a valid inquiry id only', () => {
  expect(inquiryTag(INQUIRY)).toEqual({ tags: [{ name: 'inquiry_id', value: INQUIRY }] })
  expect(inquiryTag(undefined)).toEqual({})
  expect(inquiryTag('č ž')).toEqual({})
})

it('ties a sent email to its inquiry', async () => {
  await writeEmailLog({ email: 'a@example.com', type: 't', status: 'sent', metadata: { inquiryId: INQUIRY } })
  await writeEmailLog({ email: 'a@example.com', type: 't', status: 'sent' })
  expect(mockInsert.mock.calls.map(([row]) => row.inquiry_id)).toEqual([INQUIRY, null])
})

it.each([[{ inquiry_id: INQUIRY }], [[{ name: 'inquiry_id', value: INQUIRY }]]])('ties a delivery event to its inquiry: %j', async (tags) => {
  expect((await event(tags)).status).toBe(200)
  expect(mockUpsert.mock.calls[0][0].inquiry_id).toBe(INQUIRY)
})

it('keeps an earlier link when the event has no tag', async () => {
  await event()
  expect(mockUpsert.mock.calls[0][0]).not.toHaveProperty('inquiry_id')
})

it('ignores events about a deleted inquiry, so that they are not sent again', async () => {
  mockUpsert.mockResolvedValue({ error: { code: '23503', message: 'fk' } })
  expect((await event({ inquiry_id: INQUIRY })).status).toBe(200)
  expect((await event()).status).toBe(503)
})

it('keeps the delivery and the bounce for the cancellation of an inquiry', async () => {
  for (const type of ['email.sent', 'email.delivered', 'email.opened', 'email.bounced']) await event(undefined, type)
  const kept = mockUpsert.mock.calls.map(([row]) => ['delivered_at', 'bounced_at'].filter((field) => field in row))
  expect(kept).toEqual([[], ['delivered_at'], [], ['bounced_at']])
})
