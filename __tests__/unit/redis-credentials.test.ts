/** @jest-environment node */
import { redisCredentials } from '@/lib/cache/redis-client'

const NAMES = ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']
const set = (...values: string[]) => NAMES.forEach((n, i) => (values[i] ? (process.env[n] = values[i]) : delete process.env[n]))
afterEach(() => set())

it('never mixes a URL and a token of two databases', () => {
  set('https://kv.synthetic.invalid', '', 'https://up.synthetic.invalid', 'up-token')
  expect(redisCredentials()).toEqual({ url: 'https://up.synthetic.invalid', token: 'up-token' })
  set('https://kv.synthetic.invalid', '', '', 'up-token')
  expect(redisCredentials()).toBeNull()
  set('https://kv.synthetic.invalid', 'kv-token', 'https://up.synthetic.invalid', 'up-token')
  expect(redisCredentials()).toEqual({ url: 'https://kv.synthetic.invalid', token: 'kv-token' })
})

it('rejects invalid URLs without exposing credentials',()=>{set('not-a-url','synthetic','','');expect(redisCredentials()).toBeNull()})
