import { NextResponse } from 'next/server'

/**
 * Advanced AI features. All are off unless the variable is exactly 'true'. They are read from the
 * environment and not from the database, so a database outage cannot switch them on. See ENV_FLAGS.md.
 */
export type AdvancedAIFlag =
  | 'AI_SANDBOX_ENABLED'
  | 'AI_LANGCHAIN_ENABLED'
  | 'AI_RAG_ENABLED'
  | 'AI_SEMANTIC_CACHE_ENABLED'

export function isAdvancedAIOn(flag: AdvancedAIFlag): boolean {
  return process.env[flag] === 'true'
}

/** For routes. The code behind each feature checks its flag again. */
export function featureDisabled(): NextResponse {
  const message = 'Ta funkcija ni na voljo.'
  return NextResponse.json(
    { ok: false, error: message, canonical_error: { code: 'FEATURE_DISABLED', message } },
    { status: 503 }
  )
}
