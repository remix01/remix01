import { matchPartnersForRequest } from '@/lib/agents/matching/smartMatchingAgent'
import { enqueue } from '@/lib/jobs/queue'
import { supabaseAdmin } from '@/lib/supabase-admin'

interface Inquiry {
  id: string
  title: string
  description: string | null
  location_city: string
  budget_max: number | null
}

/**
 * Emails the craftsmen matched to an inquiry and schedules their reminders (24h/48h).
 * Their in-app notifications come from the notification-sweep cron. Returns the number of matched craftsmen.
 */
export async function emailMatchedCraftsmen(inquiry: Inquiry, categoryName: string | null): Promise<number> {
  const { matches } = await matchPartnersForRequest({ requestId: inquiry.id })
  if (!matches.length) return 0

  const { data: profiles } = await supabaseAdmin
    .from('profiles')
    .select('id, email')
    .in('id', matches.map((m) => m.partnerId))

  const baseUrl = process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://liftgo.net'
  // Awaited: work left behind after the response may be paused or lost
  await Promise.all((profiles ?? []).filter((profile) => profile.email).flatMap(({ email }) => {
    const payload = {
      to: email,
      template: 'marketplace_match_new_request',
      povprasevanjeId: inquiry.id,
      customer_name: 'Naročnik',
      category: categoryName || inquiry.title,
      location: inquiry.location_city,
      description: inquiry.description || '',
      budget: inquiry.budget_max ? `€${inquiry.budget_max}` : 'Po dogovoru',
      link: `${baseUrl}/obrtnik/povprasevanja/${inquiry.id}`,
    }
    return [
      enqueue('sendEmail', payload).catch(err => console.error('[EMAIL] match notify enqueue failed', err)),
      enqueue('sendEmail', { ...payload, customData: { reminder: '24h' } }, { delay: 24 * 60 * 60 }).catch(err => console.error('[EMAIL] 24h reminder enqueue failed', err)),
      enqueue('sendEmail', { ...payload, customData: { reminder: '48h' } }, { delay: 48 * 60 * 60 }).catch(err => console.error('[EMAIL] 48h reminder enqueue failed', err)),
    ]
  }))
  return matches.length
}
