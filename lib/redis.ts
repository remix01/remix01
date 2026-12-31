/**
 * The Upstash Redis client (UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN).
 * One client for the whole app: it lives in lib/cache/redis-client.ts. Null when not configured.
 */
export { getRedis, isRedisAvailable } from '@/lib/cache/redis-client'
