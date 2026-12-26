const ping=jest.fn()
jest.mock('@upstash/redis',()=>({Redis:class{ping=ping}}))
import {checkRedisReadiness,resetRedis,isRedisAvailable,getRedis} from '@/lib/cache/redis-client'
it('initializing a Redis object does not establish readiness',()=>{
 process.env.KV_REST_API_URL='https://synthetic.upstash.io';process.env.KV_REST_API_TOKEN='synthetic';resetRedis();getRedis();expect(isRedisAvailable()).toBe(false)
})

it('readiness requires PONG and degrades again on outage',async()=>{
 resetRedis();ping.mockResolvedValue('PONG');expect(await checkRedisReadiness()).toBe(true)
 ping.mockRejectedValue(new Error('ENOTFOUND'));expect(await checkRedisReadiness()).toBe(false);expect(isRedisAvailable()).toBe(false)
})
import {GET as health} from '@/app/api/health/route'
it('missing Stripe key keeps health unready and reports names only',async()=>{
 delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
 const result=await health();expect(result.status).toBe(503)
 const body=await result.json();expect(body.readiness.ok).toBe(false);expect(body.degraded.redis).toBe(true);expect(JSON.stringify(body)).toContain('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY');expect(JSON.stringify(body)).not.toContain('synthetic')
})
