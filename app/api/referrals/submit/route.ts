import { NextRequest } from 'next/server'
import { z } from 'zod'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { createClient } from '@/lib/supabase/server'
import { sendEmail } from '@/lib/email/sender'
import { escapeHtml } from '@/lib/email/security'
import { apiSuccess, badRequest, conflict, forbidden, internalError, unauthorized } from '@/lib/api-response'
import { REFERRAL_POINTS, submitReferral, type ReferralRefusal } from '@/lib/referral/submitReferral'

const referralSchema = z.object({
  referralCode: z.string().trim().min(1).max(40),
  // Older form of the request. Accepted only for the signed-in craftsman, never for somebody else.
  newCraftworkerId: z.string().uuid('Invalid craftworker ID').optional(),
})

const REFUSALS: Record<ReferralRefusal, () => ReturnType<typeof badRequest>> = {
  not_craftsman: () => forbidden('Priporočilo lahko odda samo mojster.'),
  too_late: () => badRequest('Priporočilo je mogoče oddati v 30 dneh po registraciji.'),
  invalid_code: () => badRequest('Koda priporočila ni veljavna.'),
  already_referred: () => conflict('Priporočilo je že zabeleženo.'),
}

/** The new craftsman enters the code of the craftsman who referred them. */
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return unauthorized()
    if (!user.email_confirmed_at) return forbidden('Najprej potrdite e-poštni naslov.')

    const parsed = referralSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return badRequest('Koda priporočila ni veljavna.')
    const { referralCode, newCraftworkerId } = parsed.data
    if (newCraftworkerId && newCraftworkerId !== user.id) {
      return forbidden('Priporočilo lahko oddate samo zase.')
    }

    const outcome = await submitReferral(user.id, referralCode)
    if (!outcome.ok) return REFUSALS[outcome.reason]()

    // Only now is the referral saved. A failed e-mail does not undo it.
    await notifyReferrer(outcome.referrerId, outcome.referrerPoints).catch((error) => {
      console.error('[referral-submit] Email error:', error)
    })

    // The referrer's total is theirs to see, so the answer holds only the points of this referral
    return apiSuccess({ loyaltyPoints: REFERRAL_POINTS })
  } catch (error) {
    console.error('[referral-submit] Error:', error)
    return internalError('Failed to process referral.')
  }
}

async function notifyReferrer(referrerId: string, points: number) {
  const { data: referrer } = await supabaseAdmin
    .from('profiles')
    .select('email, full_name')
    .eq('id', referrerId)
    .maybeSingle()
  if (!referrer?.email) return

  await sendEmail(referrer.email, {
    subject: 'Hvala za priporočilo!',
    html: `
            <h2>Hvala za priporočilo!</h2>
            <p>Pozdravljeni ${escapeHtml(referrer.full_name ?? '')},</p>
            <p>Prejeli ste <strong>${REFERRAL_POINTS} zvestobnih točk</strong> za uspešno priporočilo novega mojstra na LiftGO platformo.</p>
            <p>Vaše zvestobne točke: <strong>${points}</strong></p>
            <p>To pomeni dodatni popust na vašo provizijo! 100 točk = 0.5% popust.</p>
            <p>Hvala, da ste del LiftGO skupnosti!</p>
            <p>Ekipa LiftGO</p>
          `,
  })
}
