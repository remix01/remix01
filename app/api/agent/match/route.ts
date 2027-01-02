import { isStructuredError } from '@/lib/utils/error'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { matchObrtnikiForPovprasevanje } from '@/lib/agent/liftgo-agent'
import { runRouteGuardrails } from '@/lib/agents/guardrails-access'
import { handleAuthError } from '@/lib/api/auth-errors'
import { checkAIRateLimit } from '@/lib/rate-limit/limiters'

const bodySchema = z.object({ povprasevanjeId: z.string().uuid() })

/**
 * Recommended craftsmen for the customer's own povpraševanje. Uses the shared matcher, no AI model,
 * so it does not count in the AI quota. Leads and notifications are sent when the request is created.
 */
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError) return handleAuthError(authError)
    if (!user) {
      const message = 'Nepooblaščen dostop.'
      return NextResponse.json(
        { ok: false, error: message, canonical_error: { code: 'UNAUTHORIZED', message } },
        { status: 401 }
      )
    }

    const rateLimited = await checkAIRateLimit(request, user.id)
    if (rateLimited) return rateLimited

    const body: unknown = await request.json().catch(() => null)
    const parsed = bodySchema.safeParse(body)
    if (!parsed.success) {
      const missing = !(body as { povprasevanjeId?: unknown } | null)?.povprasevanjeId
      return NextResponse.json(
        { error: missing ? 'povprasevanjeId je obvezen' : 'povprasevanjeId ni veljaven' },
        { status: 400 }
      )
    }
    const { povprasevanjeId } = parsed.data

    // Ownership comes before anything else that reads or writes. A foreign and
    // an unknown id get the same answer, so ids cannot be probed.
    const { data: povprasevanje, error: ownerError } = await supabase
      .from('povprasevanja')
      .select('narocnik_id')
      .eq('id', povprasevanjeId)
      .maybeSingle()

    if (ownerError) throw ownerError
    if (!povprasevanje || povprasevanje.narocnik_id !== user.id) {
      return NextResponse.json(
        { error: 'Nimate dostopa do tega povpraševanja' },
        { status: 403 }
      )
    }

    // Run guardrails via shared route policy helper
    try {
      await runRouteGuardrails('agent.match', { povprasevanjeId }, {
        id: user.id,
        email: undefined,
      })
    } catch (error: unknown) {
      return NextResponse.json(
        { error: isStructuredError(error) ? error.error : 'Forbidden' },
        { status: isStructuredError(error) ? error.code : 403 }
      )
    }

    const result = await matchObrtnikiForPovprasevanje(povprasevanjeId)

    if (result.error) {
      return NextResponse.json(
        { error: result.error },
        { status: 500 }
      )
    }

    // Keep the result for the admin statistics
    // (only the service role may write agent_matches)
    const { error: insertError } = await supabaseAdmin
      .from('agent_matches' as any)
      .insert({
        povprasevanje_id: povprasevanjeId,
        matches: result.topMatches,
        reasoning: result.reasoning,
        created_at: new Date().toISOString(),
      } as any)

    if (insertError) {
      console.error('[v0] Error saving matches:', insertError)
      // Don't fail the response, still return the matches
    }

    return NextResponse.json({
      matches: result.topMatches,
      reasoning: result.reasoning,
    })
  } catch (error) {
    console.error('[v0] Agent API error:', error)
    return NextResponse.json(
      { error: 'Napaka pri iskanju obrtnov' },
      { status: 500 }
    )
  }
}
