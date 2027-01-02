import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/server'
import { canonicalWriteGateway } from '@/lib/services/canonicalWriteGateway'
import { withRateLimit } from '@/lib/rate-limit/with-rate-limit'
import { authLimiter } from '@/lib/rate-limit/limiters'
import { getDefaultFrom, getResendClient, resolveEmailRecipients } from '@/lib/resend'
import { checkEmailRateLimit, escapeHtml, sanitizeText } from '@/lib/email/security'
import { writeEmailLog } from '@/lib/email/email-logs'
import { signUpNewAccount } from '@/lib/registration/new-account'

const registrationSchema = z.object({
  fullName: z.string().min(1, 'Ime in priimek je obvezen.'),
  email: z.string().email('Email ni veljaven.'),
  password: z.string().min(8, 'Geslo mora biti najmanj 8 znakov.'),
  phone: z.string().optional(),
  location_city: z.string().min(1, 'Mesto je obvezno.'),
  role: z.enum(['narocnik', 'obrtnik']),
  tosAccepted: z.literal(true),
  privacyAccepted: z.literal(true),
})

async function postHandler(request: NextRequest) {
  try {
    const body = await request.json()
    const validated = registrationSchema.parse(body)
    if (validated.role === 'obrtnik') {
      return NextResponse.json(
        {
          error: 'Deprecated partner registration path.',
          code: 'DEPRECATED_ROUTE',
          canonical: '/api/registracija-mojster',
        },
        { status: 410, headers: { 'X-Deprecated-Route': '/api/registracija' } }
      )
    }

    const supabaseAdmin = createAdminClient()

    const signUp = await signUpNewAccount(supabaseAdmin, {
      email: validated.email,
      password: validated.password,
    })

    // Someone's account, confirmed or not: it must be neither changed nor removed
    if (signUp.status === 'exists') {
      return NextResponse.json({ error: 'Email že obstaja.' }, { status: 409 })
    }
    if (signUp.status === 'failed') {
      return NextResponse.json({ error: signUp.message || 'Napaka pri registraciji.' }, { status: 400 })
    }

    const { userId } = signUp

    let profileError: any = null
    try { await canonicalWriteGateway.createOrUpdateProfile({
      id: userId,
      role: validated.role,
      full_name: validated.fullName,
      phone: validated.phone || null,
      location_city: validated.location_city,
      email: validated.email,
    }, 'api.registracija.create') } catch (e) { profileError = e }

    if (profileError) {
      // Created a moment ago by this request, so nobody's data is lost
      await supabaseAdmin.auth.admin.deleteUser(userId)
      return NextResponse.json({ error: 'Napaka pri ustvarjanju profila. Poskusite znova.' }, { status: 500 })
    }

    const welcomeRateLimit = await checkEmailRateLimit({
      request,
      action: 'signup_welcome',
      email: validated.email,
      userId,
    })

    if (!welcomeRateLimit.allowed) {
      await writeEmailLog({
        email: validated.email,
        type: 'welcome_email',
        status: 'rate_limited',
        userId,
        errorMessage: `Rate limited by ${welcomeRateLimit.reason}`,
        metadata: { endpoint: '/api/registracija', retryAfter: welcomeRateLimit.retryAfter },
      })
    }

    const resend = getResendClient()
    if (resend && welcomeRateLimit.allowed) {
      try {
        await writeEmailLog({
          email: validated.email,
          type: 'welcome_email',
          status: 'pending',
          userId,
          metadata: { endpoint: '/api/registracija', role: validated.role },
        })

        const firstName = validated.fullName.trim().split(/\s+/)[0] || 'uporabnik'
        const safeFirstName = escapeHtml(sanitizeText(firstName, 120))
        const subject = 'Dobrodošli na LiftGO'
        const html = `
              <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
                <h2 style="color: #2563eb;">Dobrodošli, ${safeFirstName}!</h2>
                <p>Hvala za registracijo na LiftGO.</p>
                <p>Vaš račun je pripravljen — zdaj lahko oddate povpraševanje in hitro najdete pravega mojstra.</p>
                <p>Lep pozdrav,<br/>Ekipa LiftGO</p>
              </div>
            `

        const response = await resend.emails.send({
          from: getDefaultFrom(),
          to: resolveEmailRecipients(validated.email).to,
          subject,
          html,
        })

        if (response.error) {
          await writeEmailLog({
            email: validated.email,
            type: 'welcome_email',
            status: 'failed',
            userId,
            errorMessage: response.error.message,
            metadata: { endpoint: '/api/registracija', role: validated.role },
          })
        } else {
          await writeEmailLog({
            email: validated.email,
            type: 'welcome_email',
            status: 'sent',
            userId,
            resendEmailId: response.data?.id,
            metadata: { endpoint: '/api/registracija', role: validated.role },
          })
        }
      } catch (emailError) {
        await writeEmailLog({
          email: validated.email,
          type: 'welcome_email',
          status: 'failed',
          userId,
          errorMessage: emailError instanceof Error ? emailError.message : 'Unknown email error',
          metadata: { endpoint: '/api/registracija', role: validated.role },
        })
      }
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    if (error instanceof z.ZodError) {
      const requiresConsent = error.errors.some(
        e => e.path.includes('tosAccepted') || e.path.includes('privacyAccepted')
      )
      if (requiresConsent) {
        return NextResponse.json(
          { error: 'Sprejeti morate pogoje uporabe in politiko zasebnosti.' },
          { status: 400 }
        )
      }
      const errorMessage = error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join('; ')
      return NextResponse.json({ error: errorMessage }, { status: 400 })
    }
    return NextResponse.json({ error: 'Napaka pri registraciji. Poskusite znova.' }, { status: 500 })
  }
}

export const POST = withRateLimit(authLimiter, postHandler)
