import { supabaseAdmin } from '@/lib/supabase-admin'

type Contact = { stranka_email: string | null; stranka_telefon: string | null }

const HIDDEN: Contact = { stranka_email: null, stranka_telefon: null }

/**
 * Contacts of customers who accepted this craftsman's offer, by inquiry id. A craftsman gets
 * the contact only after that: a direct assignment or an unanswered offer is not enough.
 */
async function contactsForCraftsman(obrtnikId: string, inquiryIds: string[]): Promise<Map<string, Contact>> {
  if (!inquiryIds.length) return new Map()

  const { data: accepted, error } = await supabaseAdmin
    .from('ponudbe')
    .select('povprasevanje_id')
    .eq('obrtnik_id', obrtnikId)
    .eq('status', 'sprejeta')
    .in('povprasevanje_id', inquiryIds)
  if (error) console.error('[inquiry-contact] Accepted offers not read:', error.message)

  const acceptedIds = (accepted ?? []).map((offer) => offer.povprasevanje_id)
  if (!acceptedIds.length) return new Map()

  const { data: contacts, error: contactError } = await supabaseAdmin
    .from('povprasevanja')
    .select('id, stranka_email, stranka_telefon')
    .in('id', acceptedIds)
  if (contactError) console.error('[inquiry-contact] Contacts not read:', contactError.message)

  return new Map((contacts ?? []).map(({ id, ...contact }) => [id, contact]))
}

/** Adds `stranka_email` and `stranka_telefon`; both are null until the offer is accepted. */
export async function withContactAfterAcceptance<T extends { id: string }>(
  obrtnikId: string,
  inquiries: T[]
): Promise<(T & Contact)[]> {
  const contacts = await contactsForCraftsman(obrtnikId, inquiries.map((inquiry) => inquiry.id))
  return inquiries.map((inquiry) => ({ ...inquiry, ...(contacts.get(inquiry.id) ?? HIDDEN) }))
}
