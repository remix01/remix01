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

  it('fails closed when Redis is unreachable', async () => {
    const err = Object.assign(new TypeError('fetch failed'), {
      cause: new Error('getaddrinfo ENOTFOUND example.upstash.io'),
    })
    const redis = { set: jest.fn().mockRejectedValue(err), del: jest.fn() }
    ;(getRedis as jest.Mock).mockReturnValue(redis)
    const handler = jest.fn(async () => NextResponse.json({ ok: true }))

    const res = await withCronGuard({ jobName: 'test', lockTtlSeconds: 60 }, handler)(request())

    expect(res.status).toBe(503)
    expect(handler).not.toHaveBeenCalled()
    expect(redis.del).not.toHaveBeenCalled()
    expect((await res.json()).degraded).toBe(true)
  })

  it('skips when another run holds the lock', async () => {
    ;(getRedis as jest.Mock).mockReturnValue({ set: jest.fn().mockResolvedValue(null), del: jest.fn() })
    const handler = jest.fn(async () => NextResponse.json({ ok: true }))

    const res = await withCronGuard({ jobName: 'test', lockTtlSeconds: 60 }, handler)(request())

    expect(await res.json()).toMatchObject({ skipped: true, reason: 'already_running' })
    expect(handler).not.toHaveBeenCalled()
  })
})

describe('lock ownership and completed window',()=>{
 it('releases only the lock token acquired by this invocation',async()=>{
  const redis={set:jest.fn().mockResolvedValue('OK'),eval:jest.fn().mockResolvedValue(1)}
  ;(getRedis as jest.Mock).mockReturnValue(redis)
  const res=await withCronGuard({jobName:'owned',lockTtlSeconds:60},async()=>NextResponse.json({ok:true}))(request())
  expect(res.status).toBe(200)
  const token=redis.set.mock.calls[0][1]
  expect(token).not.toBe('1')
  expect(redis.eval.mock.calls[0][0]).toContain('ARGV[1]')
  expect(redis.eval.mock.calls[0].slice(1)).toEqual([['cron:lock:owned'],[token]])
 })
 it('rechecks the window inside the acquired lock',async()=>{
  const redis={get:jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('done'),set:jest.fn().mockResolvedValue('OK'),eval:jest.fn().mockResolvedValue(1)}
  ;(getRedis as jest.Mock).mockReturnValue(redis)
  const handler=jest.fn(async()=>NextResponse.json({ok:true}))
  const res=await withCronGuard({jobName:'window',lockTtlSeconds:60,windowKey:()=> 'same',windowTtlSeconds:100},handler)(request())
  expect((await res.json()).reason).toBe('window_completed')
  expect(handler).not.toHaveBeenCalled()
 })
})
