/**
 * Ownership-Based Access Control
 * Verifies that a user owns or has admin access to a resource
 */

import { supabaseAdmin } from '@/lib/supabase-admin'
import { Role } from './roles'

type ResourceType = 'inquiry' | 'offer' | 'escrow' | 'povprasevanje'

/**
 * Check if user owns a resource or is an admin
 * @param resource The type of resource to check
 * @param id The ID of the resource
 * @param userId The ID of the user making the request
 * @param userRole The role of the user
 * @throws Error with code 403 if user doesn't own the resource and isn't admin
 */
export async function assertOwnership(
  resource: ResourceType,
  id: string,
  userId: string,
  userRole: Role
): Promise<void> {
  // Admins always have access
  if (userRole === 'admin') {
    return
  }

  try {
    switch (resource) {
      case 'inquiry': {
        // Inquiries are identified by email (customer-submitted)
        const { data } = await supabaseAdmin
          .from('inquiries')
          .select('email')
          .eq('id', id)
          .maybeSingle()

        if (!data) {
          throw new OwnershipError('Resource not found')
        }

        // Get user email from auth
        const { data: { user: authUser } } = await supabaseAdmin.auth.admin.getUserById(userId)
        if (!authUser || (authUser as any).email !== data.email) {
          throw new OwnershipError('Forbidden')
        }
        break
      }

      case 'offer': {
        // The craftsman who made the offer, or the customer whose request it answers.
        // Being a craftsman is not enough: offers hold the prices of competitors.
        const { data: offer, error } = await supabaseAdmin
          .from('ponudbe')
          .select('obrtnik_id, povprasevanje_id')
          .eq('id', id)
          .maybeSingle()

        if (error) throw error
        if (!offer) {
          throw new OwnershipError('Resource not found')
        }
        if (offer.obrtnik_id === userId) {
          return
        }

        const { data: request, error: requestError } = await supabaseAdmin
          .from('povprasevanja')
          .select('narocnik_id')
          .eq('id', offer.povprasevanje_id)
          .maybeSingle()

        if (requestError) throw requestError
        if (!request?.narocnik_id || request.narocnik_id !== userId) {
          throw new OwnershipError('Forbidden')
        }
        break
      }

      case 'povprasevanje': {
        const { data, error } = await supabaseAdmin
          .from('povprasevanja')
          .select('narocnik_id')
          .eq('id', id)
          .maybeSingle()

        if (error) throw error
        if (!data || !data.narocnik_id || data.narocnik_id !== userId) {
          throw new OwnershipError('Forbidden')
        }
        break
      }

      case 'escrow': {
        // Escrow: partner_id OR customer_email
        const { data } = await supabaseAdmin
          .from('escrow_transactions')
          .select('partner_id, customer_email')
          .eq('id', id)
          .maybeSingle()

        if (!data) {
          throw new OwnershipError('Resource not found')
        }

        // Check if user is the partner
        if (data.partner_id === userId) {
          return
        }

        // Check if user is the customer (match email)
        const { data: { user: authUser2 } } = await supabaseAdmin.auth.admin.getUserById(userId)
        if (authUser2 && (authUser2 as any).email === data.customer_email) {
          return
        }

        throw new OwnershipError('Forbidden')
      }

      default: {
        throw new OwnershipError(`Unknown resource type: ${resource}`)
      }
    }
  } catch (error) {
    if (error instanceof OwnershipError) {
      throw error
    }
    // Log actual error but return generic message
    console.error(`[OWNERSHIP] Error checking ${resource}:`, error)
    throw new OwnershipError('Forbidden')
  }
}

/**
 * Custom error for ownership failures
 */
class OwnershipError extends Error {
  code: number

  constructor(message: string) {
    super(message)
    this.name = 'OwnershipError'
    this.code = 403
  }
}

export { OwnershipError }
