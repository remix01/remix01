import 'server-only'

import type { ConciergeLanguage } from '@/lib/ai/concierge-types'
import { planFromDescription, type ConciergePlan, type PlannerContext } from './planner'
import { findMatches, type ConciergeMatch } from './worker'

const TEXT: Record<ConciergeLanguage, { masters: string; tips: string; unavailable: string }> = {
  sl: { masters: 'Preverjeni mojstri', tips: 'Povpraševanje dopolnite z', unavailable: 'trenutno zaseden' },
  en: { masters: 'Verified professionals', tips: 'Add to your request', unavailable: 'currently busy' },
  hr: { masters: 'Provjereni majstori', tips: 'Dopunite upit', unavailable: 'trenutno zauzet' },
  de: { masters: 'Geprüfte Handwerker', tips: 'Ergänzen Sie Ihre Anfrage', unavailable: 'derzeit ausgelastet' },
  it: { masters: 'Professionisti verificati', tips: 'Completa la richiesta', unavailable: 'attualmente occupato' },
}

function formatMatch(match: ConciergeMatch, unavailable: string): string {
  const details = [
    match.city,
    match.reviews > 0 ? `${match.rating.toFixed(1)}/5 (${match.reviews})` : null,
    match.price !== null ? `${match.price} €/h` : null,
    match.availability === 'unavailable' ? unavailable : null,
  ].filter(Boolean)
  return `• ${match.name}${details.length ? ` (${details.join(', ')})` : ''}: /mojstri/${match.masterId}`
}

export function formatPlanReply(plan: ConciergePlan, matches: ConciergeMatch[][], language: ConciergeLanguage): string {
  const text = TEXT[language]
  const sections = plan.intents.flatMap((intent, i) =>
    matches[i].length
      ? [
          [
            `${text.masters} – ${intent.category.name}:`,
            ...matches[i].map((m) => formatMatch(m, text.unavailable)),
          ].join('\n'),
        ]
      : []
  )
  if (plan.suggestedImprovements.length) {
    sections.push([`${text.tips}:`, ...plan.suggestedImprovements.map((s) => `• ${s}`)].join('\n'))
  }
  return sections.join('\n\n')
}

/**
 * Planner + parallel workers. Returns null whenever the existing concierge
 * logic should answer instead: not a service request, no matches, or any error.
 */
export async function planAndMatch(message: string, context: PlannerContext): Promise<string | null> {
  try {
    const plan = await planFromDescription(message, context)
    const matches = await Promise.all(plan.intents.map(findMatches))
    if (!matches.some((m) => m.length > 0)) return null
    return formatPlanReply(plan, matches, context.language)
  } catch (error) {
    // Name only: parse errors can quote the model's output.
    console.warn('[concierge/planner] falling back:', error instanceof Error ? error.name : 'unknown')
    return null
  }
}
