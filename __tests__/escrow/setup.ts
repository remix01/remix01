import { config } from 'dotenv'
import path from 'path'

// Load .env.test for test environment
config({ path: path.resolve(process.cwd(), '.env.test') })

// Safety check: NEVER run tests with live Stripe keys
if (process.env.STRIPE_SECRET_KEY?.startsWith('sk_live_')) {
  console.error('❌ FATAL: Tests detected sk_live_ key. Aborting.')
  console.error('   Use sk_test_ keys in .env.test')
  process.exit(1)
}

// Without .env.test: made-up values, enough to load the code. The closed network keeps them harmless.
const madeUp = {
  DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test',
  STRIPE_SECRET_KEY: 'sk_test_made_up',
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_made_up',
  STRIPE_WEBHOOK_SECRET: 'whsec_made_up',
}
for (const [name, value] of Object.entries(madeUp)) process.env[name] ||= value

if (!process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) {
  console.warn('⚠️  WARNING: STRIPE_SECRET_KEY should start with sk_test_')
}

console.log('✅ Test environment loaded successfully')
console.log(`   Using Stripe key: ${process.env.STRIPE_SECRET_KEY?.substring(0, 12)}...`)
