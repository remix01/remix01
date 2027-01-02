import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { chat } from '@/lib/ai/providers'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { claimEndpointCall } from '@/lib/rate-limit/limiters'
import { DATA_NOTICE, asData, withData } from '@/lib/ai/untrusted'
import { fairLines } from '@/lib/ai/fair-share'
import { maskContactsAndStreet } from '@/lib/ai/mask-contacts'

const SAMPLE_MAX = 9000

export async function POST() {
  try {
    const { userId } = await requireAdmin()
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    // Only the title, which names the service: customers write names, phones and addresses in the description
    const { data: inquiries, error } = await supabaseAdmin
      .from('povprasevanja')
      .select('title')
      .gte('created_at', since)
      .or('kategorija.eq.other,kategorija.is.null')
      .limit(300)
    if (error) throw new Error(`[seo-insights] ${error.message}`)

    // Every inquiry gets its own line and a fair share, so a long one cannot push out the others
    const { text: sample } = fairLines((inquiries || []).map(({ title }) => `- ${maskContactsAndStreet(title)}`), SAMPLE_MAX)
    const prompt = `Na podlagi zgornjih poizvedb predlagaj nove kategorije za LiftGO. Vnosi z … na koncu so skrajšani.\nVrni:\n1) 5 predlogov kategorij (ime, slug, opis)\n2) 5 SEO blog tem.\nOdgovori v slovenščini.`
    const claim = await claimEndpointCall(userId, 'admin-seo-insights')
    const result = await claim.spend(() => chat([{ role: 'user', content: withData(prompt, asData('poizvedbe', sample, SAMPLE_MAX)) }], { systemPrompt: DATA_NOTICE, temperature: 0.3, maxTokens: 800 }))

    return NextResponse.json({ insights: result.content })
  } catch (error: any) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    const status = error?.message === 'UNAUTHORIZED' ? 401 : error?.message === 'FORBIDDEN' ? 403 : 500
    return NextResponse.json({ error: 'Napaka pri AI SEO analizi.' }, { status })
  }
}
