/** @jest-environment node */
const mockKeys: string[] = []
jest.mock('@/lib/cache/redis-client', () => ({
  getRedis: () => new Proxy({}, { get: () => (...args: unknown[]) => { mockKeys.push(JSON.stringify(args)); throw new Error('stop') } }),
}))
import { checkEmailRateLimit } from '@/lib/email/security'
import { RateLimiter } from '@/lib/rate-limit/rate-limiter'

it('the e-mail limiter keeps addresses out of the Redis keys and still tells them apart', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  const check = jest.spyOn(RateLimiter.prototype, 'check')
  const ask = (ip: string, email: string) => checkEmailRateLimit({
    request: new Request('http://localhost/', { headers: { 'x-forwarded-for': ip } }), action: 'contact_inquiry', email,
  })
  const answers = [await ask('203.0.113.7', 'Ana@example.com'), await ask('203.0.113.8', 'ana@example.com'), await ask('203.0.113.9', 'ana@example.com')]
  expect(answers.map((a) => a.allowed)).toEqual([true, true, false]) // 2 per e-mail address
  const keys = [...check.mock.calls.map(([key]) => key), ...mockKeys].join('\n')
  expect(keys).not.toMatch(/203\.0\.113|@|example/i)
})
