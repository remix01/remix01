import { randomUUID } from 'node:crypto'
import type { SupabaseClient, SignUpWithPasswordCredentials } from '@supabase/supabase-js'

type EmailSignUp = Extract<SignUpWithPasswordCredentials, { email: string }>

export type SignUpOutcome =
  | { status: 'created'; userId: string }
  | { status: 'exists' }
  | { status: 'failed'; message: string }

const TAKEN = ['user_already_exists', 'email_exists']

/**
 * Signs up and tells whether this very request created the account. Only then may the caller write
 * its profile or remove it again.
 *
 * Supabase answers a repeated sign-up of an unconfirmed address with the first account, and that of a
 * confirmed address with a made-up user without identities. It does not change the first account, so
 * the random mark in the metadata comes back only from the account made here, also when two requests
 * with the same address run at once.
 */
export async function signUpNewAccount(
  client: Pick<SupabaseClient, 'auth'>,
  credentials: EmailSignUp,
): Promise<SignUpOutcome> {
  const mark = randomUUID()
  const { data, error } = await client.auth.signUp({
    ...credentials,
    options: { ...credentials.options, data: { ...credentials.options?.data, signup_id: mark } },
  })

  if (error) {
    const taken = TAKEN.includes(error.code ?? '') || error.message.toLowerCase().includes('already registered')
    return taken ? { status: 'exists' } : { status: 'failed', message: error.message }
  }
  if (!data.user?.id) return { status: 'failed', message: 'No user returned' }
  if (data.user.identities?.length === 0 || data.user.user_metadata?.signup_id !== mark) return { status: 'exists' }
  return { status: 'created', userId: data.user.id }
}
