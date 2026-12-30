import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { QuotaExceededError } from '@/lib/ai/orchestrator'
import { isAgentAccessible, type AIAgentType } from '@/lib/agents/ai-router'
import { determineRouting } from '@/lib/ai/concierge-routing'
import { detectLanguage } from '@/lib/ai/concierge-language'
import type { ConciergeLanguage } from '@/lib/ai/concierge-types'
import { buildCacheKey, getCachedResponse, setCachedResponse } from '@/lib/ai-cache'
import { AIQuotaUnavailableError, isAIQuotaGuardOn } from '@/lib/rate-limit/ai-quota'
import { checkAIRateLimit } from '@/lib/rate-limit/limiters'
import { isFlagOn } from '@/lib/concierge/flags'
import { decodePlannerCache, encodePlannerCache, plannerCacheScope } from '@/lib/concierge/planner-cache'
import { logExplorationEvent } from '@/lib/concierge/trace'
import { planAndMatch } from '@/lib/concierge/plan-and-match'
import { runConciergeAgent } from '@/lib/concierge/run-agent'

interface ConciergeRequest {
  message: string
  language?: ConciergeLanguage
  imageUrl?: string
  location?: {
    lat: number
    lng: number
    city?: string
  } | null
}

type UserRole = 'narocnik' | 'obrtnik' | 'guest'

async function getUserContext(userId: string) {
  const [recentInquiries, preferredCategories] = await Promise.all([
    supabaseAdmin
      .from('povprasevanja')
      .select('id, title, kategorija, created_at')
      .eq('narocnik_id', userId)
      .order('created_at', { ascending: false })
      .limit(3),
    supabaseAdmin
      .from('povprasevanja')
      .select('kategorija')
      .eq('narocnik_id', userId)
      .not('kategorija', 'is', null)
      .limit(10),
  ])

  const topCategories = Object.entries(
    (preferredCategories.data || []).reduce<Record<string, number>>((acc, item) => {
      const key = item.kategorija || 'Splošno'
      acc[key] = (acc[key] || 0) + 1
      return acc
    }, {})
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([category]) => category)

  return {
    inquiries: recentInquiries.data || [],
    topCategories,
  }
}

async function getTier(userId: string): Promise<string> {
  const [{ data: profile }, { data: partner }] = await Promise.all([
    supabaseAdmin.from('profiles').select('subscription_tier').eq('id', userId).maybeSingle(),
    supabaseAdmin.from('obrtnik_profiles').select('subscription_tier').eq('id', userId).maybeSingle(),
  ])

  return profile?.subscription_tier || partner?.subscription_tier || 'start'
}

async function getUserRole(userId: string): Promise<UserRole> {
  const [{ data: profile }, { data: partner }] = await Promise.all([
    supabaseAdmin.from('profiles').select('id').eq('id', userId).maybeSingle(),
    supabaseAdmin.from('obrtnik_profiles').select('id').eq('id', userId).maybeSingle(),
  ])

  if (partner?.id) return 'obrtnik'
  if (profile?.id) return 'narocnik'
  return 'guest'
}

function filterAgentsByTier(agents: AIAgentType[], tier: string) {
  return agents.filter((agent) => isAgentAccessible(agent, tier))
}

function buildWeatherSuggestion(language: ConciergeLanguage, city?: string) {
  const month = new Date().getUTCMonth() + 1
  if (month >= 10 || month <= 3) {
    const cityName = city || 'vašem kraju'
    const byLanguage: Record<ConciergeLanguage, string> = {
      sl: `V ${cityName} je sezona dežja/mraza — želite preventivni pregled strehe ali ogrevanja?`,
      en: `In ${cityName}, wet/cold season is active — want a roof or heating inspection?`,
      hr: `U ${cityName} je kišna/hladna sezona — trebate pregled krova ili grijanja?`,
      de: `In ${cityName} ist Regen-/Kältesaison — möchten Sie eine Dach- oder Heizungsprüfung?`,
      it: `A ${cityName} è stagione fredda/piovosa: vuoi un controllo tetto o riscaldamento?`,
    }
    return byLanguage[language]
  }
  return null
}

// The widget shows the next steps as buttons, so replies carry no paths or internal labels.
const GUEST_REPLY: Record<ConciergeLanguage, string> = {
  sl: 'Pri tem vam lahko pomagajo mojstri na LiftGO. Oddajte brezplačno povpraševanje ali si oglejte mojstre.\n\nPripišite kraj, želeni termin in okvirni proračun, da boste lažje dobili ustrezno ponudbo. Za nasvet AI pomočnika se prijavite.',
  en: 'Professionals on LiftGO can help you with this. Submit a free request or browse professionals.\n\nAdd your town, preferred date and rough budget to get a suitable offer more easily. Sign in for advice from the AI assistant.',
  hr: 'U tome vam mogu pomoći majstori na LiftGO. Pošaljite besplatan upit ili pregledajte majstore.\n\nDodajte mjesto, željeni termin i okvirni budžet kako biste lakše dobili odgovarajuću ponudu. Za savjet AI pomoćnika prijavite se.',
  de: 'Dabei können Ihnen Handwerker auf LiftGO helfen. Senden Sie eine kostenlose Anfrage oder sehen Sie sich Handwerker an.\n\nErgänzen Sie Ort, Wunschtermin und ungefähres Budget, um leichter ein passendes Angebot zu erhalten. Für Rat vom KI-Assistenten melden Sie sich an.',
  it: 'I professionisti su LiftGO possono aiutarti. Invia una richiesta gratuita o sfoglia i professionisti.\n\nAggiungi località, data preferita e budget indicativo per ricevere più facilmente un\'offerta adatta. Accedi per i consigli dell\'assistente AI.',
}

const QUOTA_REPLY: Record<ConciergeLanguage, string> = {
  sl: 'Današnje število AI odgovorov ste porabili. Poskusite znova jutri ali oddajte povpraševanje.',
  en: 'You have used all AI answers for today. Try again tomorrow or submit a request.',
  hr: 'Iskoristili ste današnje AI odgovore. Pokušajte ponovno sutra ili pošaljite upit.',
  de: 'Sie haben alle KI-Antworten für heute verbraucht. Versuchen Sie es morgen erneut oder senden Sie eine Anfrage.',
  it: 'Hai esaurito le risposte AI di oggi. Riprova domani o invia una richiesta.',
}

const UNAVAILABLE_REPLY: Record<ConciergeLanguage, string> = {
  sl: 'AI pomočnik trenutno ni na voljo. Poskusite znova čez nekaj minut ali oddajte povpraševanje.',
  en: 'The AI assistant is currently unavailable. Try again in a few minutes or submit a request.',
  hr: 'AI pomoćnik trenutačno nije dostupan. Pokušajte ponovno za nekoliko minuta ili pošaljite upit.',
  de: 'Der KI-Assistent ist derzeit nicht verfügbar. Versuchen Sie es in einigen Minuten erneut oder senden Sie eine Anfrage.',
  it: 'L\'assistente AI non è al momento disponibile. Riprova tra qualche minuto o invia una richiesta.',
}

function buildFinalMessage(params: {
  language: ConciergeLanguage
  role: UserRole
  results: Array<{ agentType: AIAgentType; response: string }>
  latestInquiry?: { title?: string | null; kategorija?: string | null } | null
  proactiveSuggestion: string | null
}) {
  const introByLanguage: Record<ConciergeLanguage, string> = {
    sl: params.role === 'obrtnik' ? 'Predlog za obrtnika:' : 'Predlog za naročnika:',
    en: params.role === 'obrtnik' ? 'Suggested plan for craftsman:' : 'Suggested plan for customer:',
    hr: params.role === 'obrtnik' ? 'Prijedlog za majstora:' : 'Prijedlog za naručitelja:',
    de: params.role === 'obrtnik' ? 'Vorschlag für Handwerker:' : 'Vorschlag für Kunden:',
    it: params.role === 'obrtnik' ? 'Piano consigliato per artigiano:' : 'Piano consigliato per cliente:',
  }

  const cleanResponses = params.results
    .map((item) => item.response.trim())
    .filter(Boolean)
    .join('\n\n')

  const latestInquiryPrefixByLanguage: Record<ConciergeLanguage, string> = {
    sl: 'Vaše zadnje povpraševanje',
    en: 'Your latest inquiry',
    hr: 'Vaš zadnji upit',
    de: 'Ihre letzte Anfrage',
    it: 'La tua ultima richiesta',
  }

  const untitledByLanguage: Record<ConciergeLanguage, string> = {
    sl: 'brez naslova',
    en: 'untitled',
    hr: 'bez naslova',
    de: 'ohne Titel',
    it: 'senza titolo',
  }

  const generalCategoryByLanguage: Record<ConciergeLanguage, string> = {
    sl: 'Splošno',
    en: 'General',
    hr: 'Općenito',
    de: 'Allgemein',
    it: 'Generale',
  }

  const latestInquiryLine = params.latestInquiry
    ? `${latestInquiryPrefixByLanguage[params.language]}: ${params.latestInquiry.title || untitledByLanguage[params.language]} (${params.latestInquiry.kategorija || generalCategoryByLanguage[params.language]})`
    : null

  return [introByLanguage[params.language], cleanResponses, latestInquiryLine, params.proactiveSuggestion]
    .filter(Boolean)
    .join('\n\n')
}

export async function POST(req: NextRequest) {
  try {
    const body: ConciergeRequest = await req.json()
    const message = String(body.message || '').trim()

    if (!message) {
      return NextResponse.json({ error: 'Message is required.' }, { status: 400 })
    }

    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    const rateLimitResponse = await checkAIRateLimit(req, user?.id)
    if (rateLimitResponse) return rateLimitResponse

    const language = detectLanguage(message, body.language || 'sl')

    // Additive concierge layer: everything below is a no-op while its flag is off.
    const requestId = randomUUID()
    const plannerEnabled = isFlagOn('CONCIERGE_PLANNER_ENABLED')
    const owner = user ? { user_id: user.id } : {}
    const traceField = isFlagOn('CONCIERGE_TRACE_RESPONSE_ENABLED') ? { _trace: { requestId } } : {}
    await logExplorationEvent(requestId, 'description_received', {
      ...owner,
      language,
      messageLength: message.length,
      hasImage: Boolean(body.imageUrl),
    })

    const cacheUserScope = user?.id || 'anonymous'
    // The same text with another picture is another question.
    const imageScope = body.imageUrl ? `image=${body.imageUrl}:` : ''
    // Separate key, so switching the planner off cannot serve its cached answers.
    const cacheKey = buildCacheKey(`concierge:${plannerEnabled ? plannerCacheScope(body.location?.city) : ''}${cacheUserScope}:${language}:${imageScope}${message}`)
    const cached = await getCachedResponse(cacheKey)
    if (cached) {
      // The evidence belongs to the request that produced the answer, so point at that one.
      const source = plannerEnabled ? decodePlannerCache(cached) : { message: cached, requestId }
      return NextResponse.json({
        message: source.message,
        language,
        cached: true,
        intent: 'cached',
        usedAgents: [],
        ...(traceField._trace ? { _trace: { requestId: source.requestId ?? requestId } } : {}),
      })
    }

    const routing = determineRouting(message, Boolean(body.imageUrl))
    await logExplorationEvent(requestId, 'category_detected', { ...owner, intent: routing.intent })

    if (!user) {
      return NextResponse.json({
        message: GUEST_REPLY[language],
        language,
        intent: routing.intent,
        usedAgents: [],
        canSubmitInquiry: true,
        ...traceField,
      })
    }

    const [userContext, tier, role] = await Promise.all([getUserContext(user.id), getTier(user.id), getUserRole(user.id)])
    const allowedAgents = filterAgentsByTier(routing.requiredAgents, tier)
    let fallbackAgents: AIAgentType[] =
      allowedAgents.length > 0 ? allowedAgents : (['work_description'] as AIAgentType[])

    // null means "answer with the existing logic below".
    const plannedReply =
      plannerEnabled && role !== 'obrtnik' && !body.imageUrl
        ? await planAndMatch(message, { requestId, userId: user.id, language, city: body.location?.city })
        : null
    if (plannedReply) fallbackAgents = ['work_description']

    const attempts: Array<{ agentType: AIAgentType; response: string; failure?: 'quota' | 'unchecked' | 'unavailable' }> = plannedReply ? [{ agentType: fallbackAgents[0], response: plannedReply }] : await Promise.all(
      fallbackAgents.map(async (agentType) => {
        try {
          const response = await runConciergeAgent({
            userId: user.id,
            agentType,
            userMessage: message,
            imageUrl: body.imageUrl,
            additionalContext: JSON.stringify({ userContext, language, routingIntent: routing.intent }),
            useTools: true,
            useRAG: true,
            requestId,
          })
          return { agentType, response: response.response }
        } catch (error) {
          // Error messages name internal agents, so they are logged and not shown.
          console.warn(`[ai/concierge] ${agentType} failed:`, error instanceof Error ? error.message : error)
          return { agentType, response: '', failure: error instanceof QuotaExceededError ? 'quota' as const : error instanceof AIQuotaUnavailableError ? 'unchecked' as const : 'unavailable' as const }
        }
      })
    )
    const answered = attempts.filter((attempt) => attempt.response.trim())
    if (answered.length === 0) {
      const quotaReached = attempts.some((attempt) => attempt.failure === 'quota')
      const unchecked = attempts.some((attempt) => attempt.failure === 'unchecked')
      const refusedStatus = !isAIQuotaGuardOn() ? 200 : quotaReached ? 429 : unchecked ? 503 : 200
      return NextResponse.json({
        message: (quotaReached ? QUOTA_REPLY : UNAVAILABLE_REPLY)[language],
        language,
        intent: routing.intent,
        usedAgents: [],
        canSubmitInquiry: true,
        topCategories: userContext.topCategories,
        ...traceField,
      }, { status: refusedStatus })
    }

    const proactiveSuggestion = buildWeatherSuggestion(language, body.location?.city)

    const finalMessage = buildFinalMessage({
      language,
      role,
      results: answered,
      latestInquiry: userContext.inquiries[0],
      proactiveSuggestion,
    })

    await logExplorationEvent(requestId, 'recommendation_generated', {
      ...owner,
      source: plannedReply ? 'planner' : 'agents',
      usedAgents: fallbackAgents,
    })

    // A partial answer is shown once but not kept, so the next try can be complete.
    if (answered.length === attempts.length) await setCachedResponse(cacheKey, plannerEnabled ? encodePlannerCache(requestId, finalMessage) : finalMessage)

    return NextResponse.json({
      message: finalMessage,
      language,
      intent: routing.intent,
      usedAgents: fallbackAgents,
      canSubmitInquiry: true,
      topCategories: userContext.topCategories,
      ...traceField,
    })
  } catch (error) {
    console.error('[ai/concierge] POST error:', error)
    return NextResponse.json({ error: 'Concierge failed.' }, { status: 500 })
  }
}
