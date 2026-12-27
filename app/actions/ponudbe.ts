'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { acceptPonudbaFull, updatePonudba } from '@/lib/dal/ponudbe'
import { createAppointmentEvent } from '@/lib/mcp/calendar'
import { trackFunnelEvent, FUNNEL_EVENTS } from '@/lib/analytics/funnel'
import { withContactAfterAcceptance } from '@/lib/dal/inquiry-contact'
import { offerService } from '@/lib/services/offerService'
import { sendNotification } from '@/lib/notifications'
import { assertPonudbaTransition } from '@/lib/state/ponudbe-status'
import type { CreateOfferPayload } from '@/lib/types/offer'
import { invalidatePartnerDashboardCache } from '@/lib/partner/dashboard-summary'

export async function acceptPonudbaAction(
  ponudbaId: string,
  povprasevanjeId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { success: false, error: 'Niste prijavljeni' }

    // Delegate to DAL — handles auth, rejects other ponudbe, updates povprasevanje
    const accepted = await acceptPonudbaFull(ponudbaId, povprasevanjeId, user.id)

    // Calendar appointment (non-blocking)
    if ((accepted as any).available_date && accepted.obrtnik_id) {
      const startDateTime = new Date((accepted as any).available_date)
      startDateTime.setHours(9, 0, 0)
      const endDateTime = new Date((accepted as any).available_date)
      endDateTime.setHours(11, 0, 0)

      createAppointmentEvent({
        narocnikId: user.id,
        obrtknikId: accepted.obrtnik_id,
        title: accepted.povprasevanje?.title ?? '',
        description: accepted.povprasevanje?.description ?? '',
        locationCity: (accepted.povprasevanje as any)?.location_city ?? '',
        startDateTime: startDateTime.toISOString(),
        endDateTime: endDateTime.toISOString(),
        ponudbaId,
      }).catch(err => console.error('[v0] Calendar appointment error:', err))
    }

    trackFunnelEvent(FUNNEL_EVENTS.PONUDBA_ACCEPTED, {
      povprasevanje_id: povprasevanjeId,
      category: (accepted.povprasevanje as any)?.category_id ?? null,
      location: (accepted.povprasevanje as any)?.location_city ?? null,
      user_type: 'narocnik',
      obrtnik_id: accepted.obrtnik_id ?? undefined,
    }, user.id)

    revalidatePath(`/povprasevanja/${povprasevanjeId}`)
    revalidatePath('/povprasevanja')
    revalidatePath('/dashboard')
    revalidatePath('/partner-dashboard')
    revalidatePath('/admin/povprasevanja')

    // Invalidate ALL contractors who had offers on this povprasevanje:
    // the accepted one (acceptedOffers/activeOffers changed) and all auto-rejected
    // ones (acceptPonudbaFull marks their offers 'zavrnjena', so activeOffers changed).
    const { data: affectedOffers } = await supabase
      .from('ponudbe')
      .select('obrtnik_id')
      .eq('povprasevanje_id', povprasevanjeId)

    const affectedIds = [
      ...new Set(
        (affectedOffers ?? []).map((o: any) => o.obrtnik_id).filter(Boolean) as string[]
      ),
    ]
    await Promise.all(affectedIds.map((id) => invalidatePartnerDashboardCache(id)))

    return { success: true }
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Napaka pri sprejemu ponudbe'
    console.error('[v0] acceptPonudbaAction error:', error)
    return { success: false, error: msg }
  }
}

/**
 * Obrtnik withdraws (removes) their own pending ponudba.
 */
export async function withdrawPonudbaAction(
  ponudbaId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { success: false, error: 'Niste prijavljeni' }

    // Verify ownership and status
    const { data: ponudba } = await supabase
      .from('ponudbe')
      .select('id, obrtnik_id, status, povprasevanje_id')
      .eq('id', ponudbaId)
      .maybeSingle()

    if (!ponudba || ponudba.obrtnik_id !== user.id) {
      return { success: false, error: 'Nimate dostopa do te ponudbe' }
    }

    if (ponudba.status === 'sprejeta') {
      return { success: false, error: 'Sprejete ponudbe ni mogoče umakniti' }
    }

    assertPonudbaTransition(ponudba.status, 'umaknjena')
    const result = await updatePonudba(ponudbaId, { status: 'umaknjena' })
    if (!result) return { success: false, error: 'Napaka pri umiku ponudbe' }

    const { data: povprasevanje } = await supabase
      .from('povprasevanja')
      .select('id, narocnik_id, title')
      .eq('id', ponudba.povprasevanje_id)
      .maybeSingle()

    if (povprasevanje?.narocnik_id) {
      sendNotification({
        userId: povprasevanje.narocnik_id,
        type: 'ponudba_umaknjena',
        title: '⚠️ Ponudba umaknjena',
        message: `Obrtnik je umaknil ponudbo za "${povprasevanje.title}".`,
        link: `/povprasevanja/${povprasevanje.id}`,
        metadata: { povprasevanje_id: povprasevanje.id, ponudba_id: ponudbaId },
      }).catch((err) => console.error('[v0] withdraw notification error:', err))
    }

    revalidatePath('/partner-dashboard')
    revalidatePath('/partner-dashboard/ponudbe')
    revalidatePath(`/povprasevanja/${ponudba.povprasevanje_id}`)
    revalidatePath('/dashboard')
    revalidatePath('/admin/ponudbe')
    revalidatePath('/admin/povprasevanja')

    await invalidatePartnerDashboardCache(user.id)

    return { success: true }
  } catch (error) {
    console.error('[v0] withdrawPonudbaAction error:', error)
    return { success: false, error: 'Napaka pri umiku ponudbe' }
  }
}

/**
 * Obrtnik edits their own pending ponudba (message, price, date).
 */
export async function updatePonudbaAction(
  ponudbaId: string,
  updates: { message?: string; price_estimate?: number; available_date?: string | null | undefined }
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { success: false, error: 'Niste prijavljeni' }

    // Verify ownership
    const { data: existing } = await supabase
      .from('ponudbe')
      .select('id, obrtnik_id, status, povprasevanje_id')
      .eq('id', ponudbaId)
      .maybeSingle()

    if (!existing || existing.obrtnik_id !== user.id) {
      return { success: false, error: 'Nimate dostopa do te ponudbe' }
    }

    if (existing.status !== 'poslana' && existing.status !== 'draft') {
      return { success: false, error: 'Zaključene ponudbe ni mogoče urejati' }
    }

    // Server action arguments come from the browser: pass on only the editable fields
    const payload: { message?: string; price_estimate?: number; available_date?: string | null } = {}
    if (updates?.message !== undefined) {
      const message = typeof updates.message === 'string' ? updates.message.trim() : ''
      if (!message || message.length > 2000) {
        return { success: false, error: 'Sporočilo mora imeti od 1 do 2000 znakov' }
      }
      payload.message = message
    }
    if (updates?.price_estimate !== undefined) {
      const price = Number(updates.price_estimate)
      if (!Number.isFinite(price) || price <= 0) {
        return { success: false, error: 'Cena mora biti večja od 0' }
      }
      payload.price_estimate = price
    }
    if (updates?.available_date !== undefined) {
      payload.available_date = updates.available_date || null
    }
    if (Object.keys(payload).length === 0) {
      return { success: false, error: 'Ni sprememb za shranjevanje' }
    }

    const result = await updatePonudba(ponudbaId, payload as any)
    if (!result) return { success: false, error: 'Napaka pri urejanju ponudbe' }

    revalidatePath('/partner-dashboard')
    revalidatePath('/partner-dashboard/ponudbe')
    revalidatePath(`/povprasevanja/${existing.povprasevanje_id}`)
    revalidatePath('/dashboard')
    revalidatePath('/admin/ponudbe')
    revalidatePath('/admin/povprasevanja')

    await invalidatePartnerDashboardCache(user.id)

    return { success: true }
  } catch (error) {
    console.error('[v0] updatePonudbaAction error:', error)
    return { success: false, error: 'Napaka pri urejanju ponudbe' }
  }
}

/**
 * Customer contacts for the signed-in craftsman, by inquiry id. Inquiries where the craftsman's
 * offer is not accepted are left out, whatever ids are asked for.
 */
export async function getAcceptedContactsAction(
  inquiryIds: string[]
): Promise<Record<string, { email: string | null; phone: string | null }>> {
  if (!Array.isArray(inquiryIds) || !inquiryIds.length) return {}
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return {}

  const ids = inquiryIds.filter((id) => typeof id === 'string').slice(0, 200)
  const rows = await withContactAfterAcceptance(user.id, ids.map((id) => ({ id })))
  return Object.fromEntries(
    rows
      .filter((row) => row.stranka_email || row.stranka_telefon)
      .map((row) => [row.id, { email: row.stranka_email, phone: row.stranka_telefon }])
  )
}

/**
 * Obrtnik creates a new ponudba for an open povpraševanje.
 */
export async function createPonudbaAction(
  payload: CreateOfferPayload
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { success: false, error: 'Niste prijavljeni' }

    await offerService.createPonudba(user.id, {
      povprasevanje_id: payload.povprasevanje_id,
      obrtnik_id: user.id,
      title: payload.title?.trim() ?? null,
      message: payload.message,
      price_estimate: payload.price_estimate,
      price_type: payload.price_type ?? 'ocena',
      available_date: payload.available_date ?? undefined,
      ...(payload.estimated_duration ? { estimated_duration: payload.estimated_duration } : {}),
    })

    revalidatePath('/partner-dashboard')
    revalidatePath('/partner-dashboard/ponudbe')
    revalidatePath(`/povprasevanja/${payload.povprasevanje_id}`)
    revalidatePath('/dashboard')
    revalidatePath('/admin/ponudbe')
    revalidatePath('/admin/povprasevanja')

    await invalidatePartnerDashboardCache(user.id)

    return { success: true }
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Napaka pri oddaji ponudbe'
    console.error('[v0] createPonudbaAction error:', error)
    return { success: false, error: msg }
  }
}
