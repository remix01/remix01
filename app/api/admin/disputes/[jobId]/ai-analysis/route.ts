import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { DISPUTE_MESSAGES_MAX, getDisputeDetails } from '@/lib/services/escrowReview'
import { chat } from '@/lib/ai/providers'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { claimEndpointCall } from '@/lib/rate-limit/limiters'
import { DATA_NOTICE, asData, clipFields, withData } from '@/lib/ai/untrusted'
import { fairTranscript } from '@/lib/ai/fair-share'

const TRANSCRIPT_MAX = 6000

interface RouteContext { params: Promise<{ jobId: string }> }

export async function GET(_: Request, context: RouteContext) {
  try {
    const { userId } = await requireAdmin()
    const { jobId } = await context.params

    const details = await getDisputeDetails(jobId)
    if (!details) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const { messages, dispute } = details
    // Both sides get a fair share, whoever wrote longer or more. The role is from the database:
    // two people can have the same name, or one a name that looks like the other
    const transcript = fairTranscript(messages.map(({ senderId, role, sender, body }) => ({
      senderId, sender: `[${role === 'customer' ? 'naročnik' : 'mojster'}] ${sender}`, body,
    })), TRANSCRIPT_MAX)
    const more = messages.length >= DISPUTE_MESSAGES_MAX ? ' ali več' : ''
    const incomplete = (transcript.cut + transcript.omitted > 0 || more)
      && `Pogovor ni popoln (skrajšanih sporočil: ${transcript.cut}, izpuščenih starejših: ${transcript.omitted}${more}).`

    const facts = clipFields({
      status: details.status,
      placilo_eur: (details.amountCents / 100).toFixed(2),
      provizija_eur: (details.commissionCents / 100).toFixed(2),
      spor_odprl: dispute.opened_by_role ?? 'ni znano',
      razlog_spora: dispute.reason || 'ni naveden',
      opis_spora: dispute.description || undefined,
      projekt: details.title,
    }, { status: 50, spor_odprl: 50, razlog_spora: 2000, opis_spora: 4000, projekt: 200 })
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
