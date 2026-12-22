/** @jest-environment node */
import { NextRequest, NextResponse } from 'next/server'
import { withCronGuard } from '@/lib/cron/cronGuard'
import { getRedis } from '@/lib/cache/redis-client'

jest.mock('@/lib/cache/redis-client', () => ({ getRedis: jest.fn() }))

const request = () =>
  new NextRequest('http://localhost/api/cron/test', {
    headers: { authorization: 'Bearer secret' },
  })

describe('withCronGuard', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    process.env.CRON_SECRET = 'secret'
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    delete process.env.CRON_SECRET
    jest.restoreAllMocks()
  })

  it('runs unlocked and logs the underlying cause when Redis is unreachable', async () => {
    const err = Object.assign(new TypeError('fetch failed'), {
      cause: new Error('getaddrinfo ENOTFOUND example.upstash.io'),
    })
    const redis = { set: jest.fn().mockRejectedValue(err), del: jest.fn() }
    ;(getRedis as jest.Mock).mockReturnValue(redis)
    const handler = jest.fn(async () => NextResponse.json({ ok: true }))

    const res = await withCronGuard({ jobName: 'test', lockTtlSeconds: 60 }, handler)(request())

    expect(res.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(redis.del).not.toHaveBeenCalled()
    expect(warn.mock.calls[0][0]).toContain('ENOTFOUND')
  })

  it('skips when another run holds the lock', async () => {
    ;(getRedis as jest.Mock).mockReturnValue({ set: jest.fn().mockResolvedValue(null), del: jest.fn() })
    const handler = jest.fn(async () => NextResponse.json({ ok: true }))

    const res = await withCronGuard({ jobName: 'test', lockTtlSeconds: 60 }, handler)(request())

    expect(await res.json()).toMatchObject({ skipped: true, reason: 'already_running' })
    expect(handler).not.toHaveBeenCalled()
  })
})
