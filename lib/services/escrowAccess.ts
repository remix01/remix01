import type { User } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getEscrowTransaction } from '@/lib/escrow'

/** Who the user is in this escrow. Older rows know the customer only by e-mail. */
export function escrowParty(escrow: any, user: Pick<User, 'id' | 'email'>): 'customer' | 'partner' | null {
  if (escrow.partner_id && escrow.partner_id === user.id) return 'partner'
  if (escrow.user_id) return escrow.user_id === user.id ? 'customer' : null
  return !!user.email && escrow.customer_email === user.email ? 'customer' : null
}

/** The customer pages know the accepted offer, other callers the escrow itself. */
export async function findEscrow(ref: { escrowId?: unknown; ponudbaId?: unknown }) {
  if (typeof ref.escrowId === 'string' && ref.escrowId) return getEscrowTransaction(ref.escrowId)
  if (typeof ref.ponudbaId !== 'string' || !ref.ponudbaId) return null

  const { data, error } = await supabaseAdmin
    .from('escrow_transactions')
    .select('*')
    .eq('ponudba_id', ref.ponudbaId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(`[ESCROW] findEscrow: ${error.message}`)
  return data
}

/** Refunds and dispute decisions move money: finance and super admins only. */
export const ESCROW_ADMIN_ROLES: ('super_admin' | 'finance')[] = ['super_admin', 'finance']
