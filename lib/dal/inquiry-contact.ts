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
    .select('id, narocnik_id, stranka_email, stranka_telefon')
    .in('id', acceptedIds)
  if (contactError) console.error('[inquiry-contact] Contacts not read:', contactError.message)

  // Signed-in customers leave no contact on the inquiry; theirs is in the profile
  const customerIds = (contacts ?? []).flatMap((c) => (c.narocnik_id && !(c.stranka_email && c.stranka_telefon) ? [c.narocnik_id] : []))
  const profiles = new Map<string, { email: string | null; phone: string | null }>()
  if (customerIds.length) {
    const { data, error: profileError } = await supabaseAdmin.from('profiles').select('id, email, phone').in('id', customerIds)
    if (profileError) console.error('[inquiry-contact] Profiles not read:', profileError.message)
    for (const profile of data ?? []) profiles.set(profile.id, profile)
  }

  return new Map((contacts ?? []).map((c) => {
    const profile = c.narocnik_id ? profiles.get(c.narocnik_id) : undefined
    return [c.id, {
      stranka_email: c.stranka_email || profile?.email || null,
      stranka_telefon: c.stranka_telefon || profile?.phone || null,
    }]
  }))
}

/** Adds `stranka_email` and `stranka_telefon`; both are null until the offer is accepted. */
export async function withContactAfterAcceptance<T extends { id: string }>(
  obrtnikId: string,
  inquiries: T[]
): Promise<(T & Contact)[]> {
  const contacts = await contactsForCraftsman(obrtnikId, inquiries.map((inquiry) => inquiry.id))
  return inquiries.map((inquiry) => ({ ...inquiry, ...(contacts.get(inquiry.id) ?? HIDDEN) }))
}
