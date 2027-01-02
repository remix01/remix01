import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { chat } from '@/lib/ai/providers'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { claimEndpointCall } from '@/lib/rate-limit/limiters'
import { DATA_NOTICE, asData, clipFields, withData } from '@/lib/ai/untrusted'

interface RouteContext { params: Promise<{ jobId: string }> }

export async function GET(_: Request, context: RouteContext) {
  try {
    const { userId } = await requireAdmin()
    const { jobId } = await context.params

    const { data: job } = await supabaseAdmin
      .from('job')
      .select(`
        id,
        title,
        status,
        payment:payment_id(amount, platform_fee, dispute_reason, status),
        conversation:conversation_id(message(body, created_at, sender:user_id(name)))
      `)
      .eq('id', jobId)
      .single()

    if (!job) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const messages = (job as any).conversation?.message || []
    const transcript = messages.map((m: any) => `${m.sender?.name || 'Unknown'}: ${m.body}`).join('\n').slice(0, 6000)
    const payment = (job as any).payment

    const facts = clipFields({
      status: (job as any).status,
      placilo_eur: Number(payment?.amount || 0).toFixed(2),
      provizija_eur: Number(payment?.platform_fee || 0).toFixed(2),
      razlog_spora: payment?.dispute_reason || 'ni naveden',
      projekt: (job as any).title,
    }, { status: 50, razlog_spora: 6000, projekt: 200 })
    const prompt = `Analiziraj spor in odgovori v slovenščini.\n\nVrni točno v formatu:\nPOVZETEK:\n...\n\nPREVERBA PRAVIL:\n...\n\nPREDLOG REŠITVE:\n...`

    const claim = await claimEndpointCall(userId, 'admin-dispute-analysis')
    const ai = await claim.spend(() => chat([{ role: 'user', content: withData(prompt, asData('spor', facts, 8000), asData('pogovor', transcript, 6000)) }], { systemPrompt: DATA_NOTICE, temperature: 0.2, maxTokens: 700 }))

    return NextResponse.json({ analysis: ai.content })
  } catch (error: any) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    const status = error?.message === 'UNAUTHORIZED' ? 401 : error?.message === 'FORBIDDEN' ? 403 : 500
    return NextResponse.json({ error: 'Napaka pri AI analizi.' }, { status })
  }
}
