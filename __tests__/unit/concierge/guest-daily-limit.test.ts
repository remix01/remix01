/** The guest daily limit against a small Redis stand-in where every call takes a moment, as on a network. */
const counts = new Map<string, number>()
const sets = new Map<string, number>()
let down = false

const redis = {
  pipeline() {
    const commands: Array<() => number> = []
    const pipe = {
      incr: (key: string) => (commands.push(() => { counts.set(key, (counts.get(key) ?? 0) + 1); return counts.get(key)! }), pipe),
      expire: () => (commands.push(() => 1), pipe),
      zremrangebyscore: () => (commands.push(() => 0), pipe),
      zcard: (key: string) => (commands.push(() => sets.get(key) ?? 0), pipe),
      exec: async () => {
        if (down) throw new Error('Redis is down')
        await new Promise((resolve) => setTimeout(resolve, 5))
        return commands.map((run) => run())
      },
    }
    return pipe
  },
  zadd: async (key: string) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    sets.set(key, (sets.get(key) ?? 0) + 1)
  },
}
jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => redis }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: {} }))

import { NextRequest } from 'next/server'
import { withinGuestDailyLimit } from '@/lib/rate-limit/limiters'

const allowedOf = async (requests: number, address: string) => {
  const answers = await Promise.all(Array.from({ length: requests }, () =>
    withinGuestDailyLimit(new NextRequest('http://localhost/', { headers: { 'x-forwarded-for': address } }))))
  return answers.filter(Boolean).length
}

it('lets exactly 20 of 50 concurrent messages through, per address', async () => {
  expect(await allowedOf(50, '10.1.0.1')).toBe(20)
  expect(await allowedOf(1, '10.1.0.1')).toBe(0)
  expect(await allowedOf(5, '10.1.0.2')).toBe(5)
  expect([...counts.keys()].join()).not.toContain('10.1.0')
})

it('still limits when Redis fails', async () => {
  down = true
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await allowedOf(50, '10.1.0.3')).toBe(20)
})
