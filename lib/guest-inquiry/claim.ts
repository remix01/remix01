import 'server-only'
import type { User } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { ensureCustomerProfile, getProfileByUserId } from '@/lib/auth/profiles'
import { isGuestTokenValid, normalizeEmail, readGuestToken } from './link'

type Inquiry = { id: string; title: string; email: string }

export type GuestClaim =
  | { state: 'invalid' }
  /** Already belongs to an account; `mine` when it is this one. */
  | { state: 'linked'; inquiryId: string; mine: boolean }
  | { state: 'sign_in' | 'wrong_account' | 'not_customer' | 'ready'; inquiry: Inquiry }

type Account = Pick<User, 'id' | 'email' | 'user_metadata'>

/**
 * What the holder of the link may do. The link proves access to the guest's mailbox; accounts do
 * not, because sign-up does not verify the address. Both are required: link and same address.
 */
export async function getGuestClaim(token: string | null | undefined, user: Account | null): Promise<GuestClaim> {
  const parsed = readGuestToken(token)
  if (!parsed) return { state: 'invalid' }

  const { data, error } = await supabaseAdmin
    .from('povprasevanja')
    .select('id, title, narocnik_id, stranka_email')
    .eq('id', parsed.inquiryId)
    .maybeSingle()
  if (error) throw new Error(`[guest-claim] Inquiry not read: ${error.message}`)
  if (!data?.stranka_email || !isGuestTokenValid(parsed, data.stranka_email)) return { state: 'invalid' }

  if (data.narocnik_id) return { state: 'linked', inquiryId: data.id, mine: data.narocnik_id === user?.id }

  const inquiry = { id: data.id, title: data.title, email: data.stranka_email }
  if (!user) return { state: 'sign_in', inquiry }

  const profile = (await getProfileByUserId(user.id)) as { role?: string | null } | null
  if (profile?.role && profile.role !== 'narocnik') return { state: 'not_customer', inquiry }
  if (normalizeEmail(user.email ?? '') !== normalizeEmail(inquiry.email)) return { state: 'wrong_account', inquiry }
  return { state: 'ready', inquiry }
}

/** Links the inquiry to the account. Returns its id, or null when the account may not have it. */
export async function claimGuestInquiry(token: string | null | undefined, user: Account): Promise<string | null> {
  const claim = await getGuestClaim(token, user)
  if (claim.state === 'linked') return claim.mine ? claim.inquiryId : null
  if (claim.state !== 'ready') return null

  const profile = await ensureCustomerProfile(user, 'guest-inquiry.claim')
  if (profile.role !== 'narocnik') return null

  // The null check in the update decides when two requests arrive together
  const { data, error } = await supabaseAdmin
    .from('povprasevanja')
    .update({ narocnik_id: user.id })
    .eq('id', claim.inquiry.id)
    .is('narocnik_id', null)
    .select('id')
    .maybeSingle()
  if (error) throw new Error(`[guest-claim] Inquiry not linked: ${error.message}`)
  if (data) return data.id

  const now = await getGuestClaim(token, user)
  return now.state === 'linked' && now.mine ? now.inquiryId : null
}

/** ana.novak@example.com → a***@example.com */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  return `${email.slice(0, 1)}***${email.slice(at)}`
}
