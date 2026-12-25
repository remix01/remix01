/** @jest-environment node */
import { redisCredentials } from '@/lib/cache/redis-client'

const NAMES = ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']
const set = (...values: string[]) => NAMES.forEach((n, i) => (values[i] ? (process.env[n] = values[i]) : delete process.env[n]))
afterEach(() => set())

it('never mixes a URL and a token of two databases', () => {
  set('kv-url', '', 'up-url', 'up-token')
  expect(redisCredentials()).toEqual({ url: 'up-url', token: 'up-token' })
  set('kv-url', '', '', 'up-token')
  expect(redisCredentials()).toBeNull()
  set('kv-url', 'kv-token', 'up-url', 'up-token')
  expect(redisCredentials()).toEqual({ url: 'kv-url', token: 'kv-token' })
})
