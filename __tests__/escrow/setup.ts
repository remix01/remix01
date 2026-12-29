import { requireIsolatedDatabase, requireIsolatedApp, requireStripeTestMode } from '../helpers/isolatedEnvironment'
import { config } from 'dotenv'
import path from 'path'

// Load .env.test for test environment
config({ path: path.resolve(process.cwd(), '.env.test') })

// Verify required env vars
const required = [
  'DATABASE_URL',
  'STRIPE_SECRET_KEY',
  'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
  'STRIPE_WEBHOOK_SECRET',
]

const missing = required.filter((key) => !process.env[key])
if (missing.length > 0) {
  throw new Error(`ISOLATED_TEST_ENV_REQUIRED: missing ${missing.join(', ')}`)
}

requireStripeTestMode()
requireIsolatedDatabase()
requireIsolatedApp()
console.log('Isolated Stripe test environment validated; credential values are not logged')
