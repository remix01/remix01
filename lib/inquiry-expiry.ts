import 'server-only'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { escapeHtml } from '@/lib/email/security'
import { writeEmailLog } from '@/lib/email/email-logs'
import { inquiryTag } from '@/lib/email/inquiry-tag'
import { createGuestToken, isGuestTokenValid, readGuestToken } from '@/lib/guest-inquiry/link'
import { getDefaultFrom, getResendClient, resolveEmailRecipients } from '@/lib/resend'

export const EXTENSION_PATH = '/podaljsanje-povprasevanja'
export const EXTENSION_COOKIE = 'liftgo-inquiry-extension'
const TYPE = 'inquiry_expiry_notice'

/** While off, no notice is sent and the database cancels no inquiry. */
export const areNoticesEnabled = () => process.env.INQUIRY_EXPIRY_NOTICES_ENABLED === 'true'

function notice(inquiry: { inquiry_id: string; title: string; email: string }) {
  const baseUrl = process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://liftgo.net'
  const token = createGuestToken(inquiry.inquiry_id, inquiry.email, new Date())
  const link = escapeHtml(new URL(`/api/v1/inquiry-extension?t=${token}`, baseUrl).toString())
  return {
    subject: 'Vaše povpraševanje bo kmalu preklicano',
    html: `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;">
        <h2 style="color:#0d9488;">Ali povpraševanje še potrebujete?</h2>
        <p>Za povpraševanje <strong>${escapeHtml(inquiry.title)}</strong> še niste sprejeli ponudbe. Če ga ne podaljšate, ga bomo čez 7 dni samodejno preklicali.</p>
        <p style="margin:24px 0;">
          <a href="${link}" style="background:#0d9488;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:600;">Podaljšaj za 30 dni</a>
        </p>
        <p>Če ga ne potrebujete več, vam ni treba storiti ničesar. Povezava je namenjena samo vam, zato je ne posredujte naprej.</p>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
        <p style="color:#94a3b8;font-size:12px;">LiftGO — <a href="https://liftgo.net" style="color:#0d9488;">liftgo.net</a></p>
      </div>
    `,
  }
}

/** Tells customers that an open inquiry is about to be cancelled. Returns counts only. */
export async function sendExpiryNotices() {
  const { data, error } = await supabaseAdmin.rpc('inquiries_to_notify')
  if (error) throw new Error(`Inquiries: ${error.message}`)
  const due = data ?? []
  const resend = areNoticesEnabled() ? getResendClient() : null
  if (!resend) return { enabled: false, due: due.length, sent: 0, failed: 0 }

  let sent = 0
  for (const inquiry of due) {
    const log = { email: inquiry.email, type: TYPE, metadata: { inquiryId: inquiry.inquiry_id } }
    try {
      const { data: mail, error: sendError } = await resend.emails.send(
        { from: getDefaultFrom(), to: resolveEmailRecipients(inquiry.email).to, ...inquiryTag(inquiry.inquiry_id), ...notice(inquiry) },
        { idempotencyKey: `${TYPE}/${inquiry.inquiry_id}/${inquiry.counted_from}` },
      )
      if (sendError) throw new Error(sendError.message)
      // The database cancels the inquiry 7 days after the webhook confirms the delivery of this e-mail
      if (!mail?.id) throw new Error('Resend sent no id')
      const { error: recordError } = await supabaseAdmin.rpc('record_expiry_notice', { p_inquiry_id: inquiry.inquiry_id, p_email_id: mail.id })
      if (recordError) throw new Error(`Notice not recorded: ${recordError.message}`)
      await writeEmailLog({ ...log, status: 'sent', resendEmailId: mail.id })
      sent++
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      console.error('[inquiry-expiry] Notice failed:', { inquiryId: inquiry.inquiry_id, message })
      await writeEmailLog({ ...log, status: 'failed', errorMessage: message })
    }
  }
  return { enabled: true, due: due.length, sent, failed: due.length - sent }
}

/** The inquiry that the link from the notice opens, or null. The link proves access to the mailbox. */
export async function getInquiryToExtend(token: string | null | undefined) {
  const parsed = readGuestToken(token)
  if (!parsed) return null
  const { data, error } = await supabaseAdmin
    .from('povprasevanja')
    .select('id, title, status, stranka_email, narocnik_id')
    .eq('id', parsed.inquiryId)
    .maybeSingle()
  if (error) throw new Error(`[inquiry-expiry] Inquiry not read: ${error.message}`)
  if (!data) return null

  let email = data.stranka_email
  if (!email && data.narocnik_id) {
    const profile = await supabaseAdmin.from('profiles').select('email').eq('id', data.narocnik_id).maybeSingle()
    email = profile.data?.email ?? null
  }
  if (!email || !isGuestTokenValid(parsed, email)) return null
  return { id: data.id, title: data.title, open: data.status === 'odprto' }
}

export async function extendInquiry(token: string | null | undefined): Promise<boolean> {
  const inquiry = await getInquiryToExtend(token)
  if (!inquiry?.open) return false
  const { data, error } = await supabaseAdmin.rpc('extend_inquiry', { p_inquiry_id: inquiry.id })
  if (error) throw new Error(`[inquiry-expiry] Inquiry not extended: ${error.message}`)
  return data === true
}
