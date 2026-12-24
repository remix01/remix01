import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { createClient } from '@/lib/supabase/server'

const disputeSchema = z.object({
  jobId: z.string().uuid(),
  reason: z.string().min(10).max(1000),
})

export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate user
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // 2. Parse and validate request
    const body = await request.json()
    const validation = disputeSchema.safeParse(body)
    
    if (!validation.success) {
      return NextResponse.json(
        { error: 'Invalid request data', details: validation.error.errors },
        { status: 400 }
      )
    }

    const { jobId, reason } = validation.data

    // 3. Fetch job with payment info (no user joins — two FKs to user cause type ambiguity)
    const { data: job, error: jobError } = await supabaseAdmin
      .from('job')
      .select(`*, payment:payment_id(*)`)
      .eq('id', jobId)
      .single()

    // 4. Validate job exists and user is the customer
    if (jobError || !job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    if (job.customer_id !== user.id) {
      return NextResponse.json({ error: 'Not authorized for this job' }, { status: 403 })
    }

    // 5. Validate payment exists
    if (!job.payment) {
      return NextResponse.json({ error: 'No payment found for this job' }, { status: 400 })
    }

    // 6. Can only dispute if payment is HELD or RELEASED (within dispute window)
    if (job.payment.status !== 'HELD' && job.payment.status !== 'RELEASED') {
      return NextResponse.json(
        { error: 'Payment cannot be disputed in current status', currentStatus: job.payment.status },
        { status: 400 }
      )
    }

    // 7. Update job and payment status to DISPUTED
    // Payment first: that is what stops the payout
    const { data: disputed, error: paymentUpdateError } = await supabaseAdmin
      .from('payment')
      .update({
        status: 'DISPUTED',
        dispute_reason: reason,
      })
      .eq('id', job.payment.id)
      .eq('status', job.payment.status)
      .select('id')

    if (paymentUpdateError) throw new Error(paymentUpdateError.message)
    if (!disputed?.length) {
      return NextResponse.json({ error: 'Payment status has just changed, try again' }, { status: 409 })
    }

    const { error: jobUpdateError } = await supabaseAdmin
      .from('job')
      .update({ status: 'DISPUTED' })
      .eq('id', jobId)

    if (jobUpdateError) throw new Error(jobUpdateError.message)

    // 8. Send alert email to admin
    // Fetch user names for email (separate queries to avoid dual-FK ambiguity)
    const [customerResult, craftworkerResult] = await Promise.all([
      job.customer_id
        ? supabaseAdmin.from('user').select('name, email').eq('id', job.customer_id).maybeSingle()
        : Promise.resolve({ data: null }),
      job.craftworker_id
        ? supabaseAdmin.from('user').select('name, email').eq('id', job.craftworker_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ])
    const customer = customerResult.data
    const craftworker = craftworkerResult.data

    const adminEmail = process.env.ADMIN_EMAIL || 'admin@liftgo.net'

    const { getResendClient, getDefaultFrom, resolveEmailRecipients } = await import('@/lib/resend')
    const resend = getResendClient()
    if (resend) {
      const { to: resolvedTo } = resolveEmailRecipients(adminEmail)
      await resend.emails.send({
        from: getDefaultFrom('LiftGO Admin'),
        to: resolvedTo,
        subject: `[DISPUTE] Job ${jobId} — ${customer?.name ?? 'neznani kupec'}`,
        html: `
          <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;">
            <h2 style="color:#dc2626;">⚠️ Odprt spor — zahteva takojšnjo pozornost</h2>
            <table style="width:100%;border-collapse:collapse;margin:16px 0;">
              <tr><td style="padding:8px;color:#64748b;width:35%;">Job ID:</td><td style="padding:8px;"><strong>${jobId}</strong></td></tr>
              <tr><td style="padding:8px;color:#64748b;">Kupec:</td><td style="padding:8px;">${customer?.name ?? '–'} (${customer?.email ?? '–'})</td></tr>
              <tr><td style="padding:8px;color:#64748b;">Obrtnik:</td><td style="padding:8px;">${craftworker?.name ?? '–'} (${craftworker?.email ?? '–'})</td></tr>
              <tr><td style="padding:8px;color:#64748b;">Znesek:</td><td style="padding:8px;"><strong>${job.payment.amount} EUR</strong></td></tr>
              <tr><td style="padding:8px;color:#64748b;">Razlog:</td><td style="padding:8px;">${reason}</td></tr>
            </table>
            <p style="background:#fef2f2;border-left:4px solid #dc2626;padding:12px;border-radius:4px;">
              Plačilo je zamrznjeno. Admin mora ročno razrešiti spor in ali sprostiti plačilo ali vrniti denar kupcu.
            </p>
            <p style="color:#94a3b8;font-size:12px;">LiftGO — <a href="${process.env.NEXT_PUBLIC_APP_URL}/admin">Odpri admin panel</a></p>
          </div>
        `,
      }).catch(err => console.error('[dispute] Admin email failed:', err))
    }

    // Note: Transfer is frozen - no payout will be made until dispute is resolved
    // Admin must manually review and either:
    // 1. Release payment to craftworker (set status to RELEASED)
    // 2. Refund customer (set status to REFUNDED and create Stripe refund)

    return NextResponse.json({
      success: true,
      jobId: job.id,
      jobStatus: 'DISPUTED',
      paymentStatus: 'DISPUTED',
      message: 'Dispute opened successfully. Admin team will review within 24-48 hours.',
    })

  } catch (error) {
    console.error('[dispute] Error:', error)
    return NextResponse.json(
      { error: 'Failed to open dispute', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
