/** Stops the tests when the environment points to production, and takes away keys that can send or spend. */
const PRODUCTION_SUPABASE = 'whabaeatixtymbccwigu'
const LIVE_STRIPE = /\b(sk|rk|pk)_live_/
const SENDS_OR_SPENDS = /^(RESEND|SENDGRID|POSTMARK|MAILGUN|SMTP|TWILIO|FCM|VAPID|SLACK|QSTASH|UPSTASH|KV_REST|ANTHROPIC|OPENAI|GEMINI|GOOGLE|AI_GATEWAY)_?.*(KEY|TOKEN|SECRET|PASSWORD|PASS|WEBHOOK_URL)$/

function decodedJwt(value) {
  const payload = /^[\w-]+\.([\w-]+)\.[\w-]+$/.exec(value)?.[1]
  return payload ? Buffer.from(payload, 'base64url').toString('utf8') : ''
}

/** Names only: the message ends up in logs. */
function productionVariables(env = process.env) {
  return Object.entries(env).flatMap(([name, value = '']) => {
    if (LIVE_STRIPE.test(value)) return [`${name} (Stripe LIVE)`]
    // An address or key has no spaces; text that only mentions the project is harmless
    if (/\s/.test(value.trim())) return []
    if (value.includes(PRODUCTION_SUPABASE) || decodedJwt(value).includes(PRODUCTION_SUPABASE)) {
      return [`${name} (production Supabase)`]
    }
    return []
  })
}

function assertSafe(env = process.env) {
  const found = productionVariables(env)
  if (found.length) throw new Error(`Tests stopped, the environment points to production: ${found.join(', ')}`)
}

function removeKeys(env = process.env) {
  for (const name of Object.keys(env)) if (SENDS_OR_SPENDS.test(name)) delete env[name]
}

module.exports = { assertSafe, removeKeys, productionVariables }
