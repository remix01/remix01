import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { chat } from '@/lib/ai/providers'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { claimEndpointCall } from '@/lib/rate-limit/limiters'

export async function POST() {
  try {
    const { userId } = await requireAdmin()
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    const { data: inquiries } = await supabaseAdmin
      .from('povprasevanja')
      .select('title, description, kategorija, search_query')
      .gte('created_at', since)
      .or('kategorija.eq.other,kategorija.is.null')
      .limit(300)

    const sample = (inquiries || []).map((x: any) => `- ${x.title} | ${x.description || ''}`).join('\n').slice(0, 9000)
    const prompt = `Na podlagi spodnjih poizvedb predlagaj nove kategorije za LiftGO.\nVrni:\n1) 5 predlogov kategorij (ime, slug, opis)\n2) 5 SEO blog tem.\nOdgovori v slovenščini.\n\nPodatki:\n${sample}`
    const claim = await claimEndpointCall(userId, 'admin-seo-insights')
    const result = await claim.spend(() => chat([{ role: 'user', content: prompt }], { temperature: 0.3, maxTokens: 800, payer: { job: 'admin-seo-insights', adminId: userId } }))

    return NextResponse.json({ insights: result.content })
  } catch (error: any) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    const status = error?.message === 'UNAUTHORIZED' ? 401 : error?.message === 'FORBIDDEN' ? 403 : 500
    return NextResponse.json({ error: 'Napaka pri AI SEO analizi.' }, { status })
  }
}
