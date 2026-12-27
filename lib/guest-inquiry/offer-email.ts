import 'server-only'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { escapeHtml } from '@/lib/email/security'
import { createGuestToken, GUEST_LINK_DAYS } from './link'

/**
 * Email that tells a guest about an offer, or null when there is no longer a reason to send it.
 * Built when the job runs, so neither the address nor the link passes through the queue.
 */
export async function buildGuestOfferEmail(ponudbaId: string) {
  const { data, error } = await supabaseAdmin
    .from('ponudbe')
    .select(`
      status, message, price_estimate, created_at,
      obrtnik:obrtnik_profiles(business_name, profile:profiles(full_name)),
      povprasevanje:povprasevanja(id, title, status, narocnik_id, stranka_email)
    `)
    .eq('id', ponudbaId)
    .maybeSingle()
  if (error) throw new Error(`[EMAIL] Offer not read: ${error.message}`)

  const offer = data as any
  const inquiry = offer?.povprasevanje
  if (!inquiry?.stranka_email || inquiry.narocnik_id) return null
  if (offer.status !== 'poslana' || !['odprto', 'dodeljeno'].includes(inquiry.status)) return null

  // Counted from the offer, so that a repeated job builds the same message
  const token = createGuestToken(inquiry.id, inquiry.stranka_email, new Date(offer.created_at))
  const baseUrl = process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://liftgo.net'
  const link = escapeHtml(new URL(`/api/v1/guest-inquiry?t=${token}`, baseUrl).toString())
  const craftsman = escapeHtml(offer.obrtnik?.business_name || offer.obrtnik?.profile?.full_name || 'Mojster')

  return {
    inquiryId: inquiry.id as string,
    to: inquiry.stranka_email as string,
    subject: 'Prejeli ste novo ponudbo',
    html: `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;">
        <h2 style="color:#0d9488;">Prejeli ste novo ponudbo</h2>
        <p>${craftsman} vam je poslal ponudbo za povpraševanje <strong>${escapeHtml(inquiry.title)}</strong>.</p>
        <p>Cena: ${offer.price_estimate ? `€${escapeHtml(String(offer.price_estimate))}` : 'Po dogovoru'}</p>
        <p>Sporočilo: ${escapeHtml(offer.message || '—')}</p>
        <p style="margin:24px 0;">
          <a href="${link}" style="background:#0d9488;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:600;">Poglej ponudbo</a>
        </p>
        <p>Za pregled in sprejem ponudbe se prijavite ali registrirajte s tem e-poštnim naslovom. Povezava velja ${GUEST_LINK_DAYS} dni in je namenjena samo vam, zato je ne posredujte naprej.</p>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
        <p style="color:#94a3b8;font-size:12px;">LiftGO — <a href="https://liftgo.net" style="color:#0d9488;">liftgo.net</a></p>
      </div>
    `,
  }
}
