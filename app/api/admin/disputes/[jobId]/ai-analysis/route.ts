import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { chat } from '@/lib/ai/providers'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { claimEndpointCall } from '@/lib/rate-limit/limiters'
import { DATA_NOTICE, asData, clipFields, withData } from '@/lib/ai/untrusted'
import { fairTranscript } from '@/lib/ai/fair-share'

const TRANSCRIPT_MAX = 6000
const MESSAGES_MAX = 1000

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
        customer_id,
        craftworker_id,
        payment:payment_id(amount, platform_fee, dispute_reason, status),
        conversation:conversation_id(message(body, created_at, sender_user_id, sender:sender_user_id(name)))
      `)
      .eq('id', jobId)
      // The newest, because the database returns no more than this anyway
      .order('created_at', { referencedTable: 'conversation.message', ascending: false })
      .limit(MESSAGES_MAX, { referencedTable: 'conversation.message' })
      .single()

    if (!job) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const messages = [...((job as any).conversation?.message || [])].sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)))
    // From the database: two people can have the same name, or one a name that looks like the other
    const role = (id: string) => (id === (job as any).customer_id ? 'naročnik' : id === (job as any).craftworker_id ? 'mojster' : 'drugi')
    // Both sides get a fair share, whoever wrote longer or more
    const transcript = fairTranscript(messages.map((m: any) => ({
      senderId: m.sender_user_id, sender: `[${role(m.sender_user_id)}] ${m.sender?.name || 'Unknown'}`, body: m.body,
    })), TRANSCRIPT_MAX)
    const more = messages.length >= MESSAGES_MAX ? ' ali več' : ''
    const incomplete = (transcript.cut + transcript.omitted > 0 || more)
      && `Pogovor ni popoln (skrajšanih sporočil: ${transcript.cut}, izpuščenih starejših: ${transcript.omitted}${more}).`
    const payment = (job as any).payment

    const facts = clipFields({
      status: (job as any).status,
      placilo_eur: Number(payment?.amount || 0).toFixed(2),
      provizija_eur: Number(payment?.platform_fee || 0).toFixed(2),
      razlog_spora: payment?.dispute_reason || 'ni naveden',
      projekt: (job as any).title,
    }, { status: 50, razlog_spora: 6000, projekt: 200 })
    const prompt = `Analiziraj spor in odgovori v slovenščini.\n\nVrni točno v formatu:\nPOVZETEK:\n...\n\nPREVERBA PRAVIL:\n...\n\nPREDLOG REŠITVE:\n...${incomplete ? `\n\n${incomplete} Navedi to v povzetku.` : ''}`

    const claim = await claimEndpointCall(userId, 'admin-dispute-analysis')
    const ai = await claim.spend(() => chat([{ role: 'user', content: withData(prompt, asData('spor', facts, 8000), asData('pogovor', transcript.text, TRANSCRIPT_MAX)) }], { systemPrompt: DATA_NOTICE, temperature: 0.2, maxTokens: 700 }))

    return NextResponse.json({ analysis: incomplete ? `OPOZORILO: ${incomplete} Pred odločitvijo preberite celoten pogovor.\n\n${ai.content}` : ai.content })
  } catch (error: any) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    const status = error?.message === 'UNAUTHORIZED' ? 401 : error?.message === 'FORBIDDEN' ? 403 : 500
    return NextResponse.json({ error: 'Napaka pri AI analizi.' }, { status })
  }
}
