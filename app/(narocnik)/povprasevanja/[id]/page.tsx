import { stripeTestMode } from '@/lib/stripe/testMode'
import { findEscrow } from '@/lib/services/escrowAccess'
import { notFound, redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getPovprasevanje } from '@/lib/dal/povprasevanja'
import { getPonudbeForPovprasevanje } from '@/lib/dal/ponudbe'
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

  const ponudbe = await getPonudbeForPovprasevanje(id)

  const accepted = ponudbe.find(offer => offer.status === 'sprejeta')
  let payment: 'checkout' | 'release' | 'waiting' | 'error' | null = null
  let escrowId: string | null = null
  if (accepted && stripeTestMode()) {
    try {
      const escrow = await findEscrow({ ponudbaId: accepted.id })
      if (escrow && (escrow.user_id !== user.id || escrow.partner_id !== accepted.obrtnik_id ||
          escrow.inquiry_id !== id || escrow.amount_total_cents !== Math.round(Number(accepted.price_estimate) * 100))) {
        throw new Error('Escrow mismatch')
      }
      if (!escrow || ['cancelled', 'pending'].includes(escrow.status)) {
        if (Number(accepted.price_estimate) >= 1) payment = 'checkout'
      } else if (escrow.status === 'paid' && escrow.stripe_payment_intent_id && !escrow.stripe_transfer_id &&
                 !escrow.stripe_refund_id && escrow.paid_at) {
        escrowId = escrow.id
        payment = escrow.stripe_release_status === 'release' ? 'waiting' : 'release'
      }
    } catch {
      console.error('[inquiry] Escrow verification failed')
      payment = 'error'
    }
  }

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
    v_izvedbi: 'V izvedbi',
    sporno: 'Sporno',
    ocenjeno: 'Ocenjeno',
    arhivirano: 'Arhivirano',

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
      payment={payment}
      escrowId={escrowId}
      povprasevanje={povprasevanje}
      ponudbe={ponudbe}
      id={id}
      createdDate={createdDate}
      urgencyLabels={urgencyLabels}
      statusLabels={statusLabels}
      statusColors={statusColors}
      urgencyColors={urgencyColors}
    />
  )
}
