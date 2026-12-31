import { notFound, redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getOwnLocationNotes, getPovprasevanje } from '@/lib/dal/povprasevanja'
import { getPonudbeForPovprasevanje } from '@/lib/dal/ponudbe'
import { findEscrow } from '@/lib/services/escrowAccess'
import { paymentStage } from '@/lib/payments/stage'
import { isCustomerCheckoutEnabled } from '@/lib/payments/liveGuard'
import { PovprasevanjeDetailClient } from './client'

interface Props {
  params: Promise<{ id: string }>
}

export default async function PovprasevanjeDetailPage({ params }: Props) {
  const { id } = await params
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    redirect('/prijava')
  }

  const povprasevanje = await getPovprasevanje(id)
  if (!povprasevanje) {
    notFound()
  }

  if (povprasevanje.narocnik_id !== user.id) {
    redirect('/povprasevanja')
  }

  const [ponudbe, locationNotes] = await Promise.all([
    getPonudbeForPovprasevanje(id),
    getOwnLocationNotes(id, user.id),
  ])

  // The same lookup as in the release route; null when it cannot be read
  const accepted = ponudbe.find((p) => p.status === 'sprejeta')
  const escrow = accepted
    ? await findEscrow({ ponudbaId: accepted.id }).catch((err) => {
        console.error('[povprasevanje] payment state not read:', err)
        return undefined
      })
    : undefined
  const stage = escrow === undefined ? null : paymentStage(escrow)
  const canPay = isCustomerCheckoutEnabled() && stage === 'accepted' &&
    (povprasevanje.status as string) !== 'preklicano' && (accepted?.price_estimate ?? 0) >= 1

  const createdDate = new Date(povprasevanje.created_at).toLocaleDateString('sl-SI', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  const urgencyLabels: Record<string, string> = {
    normalno: 'Normalno',
    kmalu: 'Kmalu',
    nujno: 'Nujno',
  }

  const statusLabels: Record<string, string> = {
    odprto: 'Odprto',
    dodeljeno: 'Poslano mojstru',
    v_teku: 'V teku',
    zakljuceno: 'Zaključeno',
    preklicano: 'Preklicano',
  }

  const statusColors: Record<string, string> = {
    odprto: 'bg-primary/10 text-primary',
    dodeljeno: 'bg-indigo-100 text-indigo-700',
    v_teku: 'bg-amber-100 text-amber-700',
    zakljuceno: 'bg-muted text-muted-foreground',
    preklicano: 'bg-red-100 text-red-800',
  }

  const urgencyColors: Record<string, string> = {
    normalno: 'bg-muted text-muted-foreground',
    kmalu: 'bg-amber-100 text-amber-700',
    nujno: 'bg-red-100 text-red-800',
  }

  return (
    <PovprasevanjeDetailClient
      povprasevanje={{ ...povprasevanje, location_notes: locationNotes ?? undefined }}
      ponudbe={ponudbe}
      paymentStage={stage}
      escrowId={escrow?.id}
      canPay={canPay}
      id={id}
      createdDate={createdDate}
      urgencyLabels={urgencyLabels}
      statusLabels={statusLabels}
      statusColors={statusColors}
      urgencyColors={urgencyColors}
    />
  )
}
