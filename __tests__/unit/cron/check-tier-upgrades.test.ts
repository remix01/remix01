/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/cron/check-tier-upgrades/route'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { sendEmail } from '@/lib/email/sender'

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: jest.fn() } }))
jest.mock('@/lib/email/sender', () => ({ sendEmail: jest.fn() }))

it('reads the name from the "user" table, which has no full_name column', async () => {
  process.env.CRON_SECRET = 'secret'
  jest.spyOn(console, 'log').mockImplementation(() => {})

  const craftworker = {
    id: 'cw-1',
    user_id: 'user-1',
    commission_rate: 10,
    commission_override: null,
    total_jobs_completed: 10,
    loyalty_points: 0,
    package_type: 'START',
    user: { email: 'mojster@example.com', name: 'Janez Novak' },
  }
  const select = jest.fn(() => ({ eq: async () => ({ data: [craftworker], error: null }) }))
  const update = jest.fn(() => ({ eq: async () => ({ error: null }) }))
  ;(supabaseAdmin.from as jest.Mock).mockReturnValue({ select, update })

  const res = await GET(
    new NextRequest('http://localhost/api/cron/check-tier-upgrades', {
      headers: { authorization: 'Bearer secret' },
    }),
  )

  expect(res.status).toBe(200)
  expect(select).toHaveBeenCalledWith(expect.stringContaining('user:user_id(email, name)'))
  expect((await res.json()).details).toEqual([expect.objectContaining({ name: 'Janez Novak', newRate: 8 })])
  expect(sendEmail).toHaveBeenCalledWith(
    'mojster@example.com',
    expect.objectContaining({ html: expect.stringContaining('Janez Novak') }),
  )
})
