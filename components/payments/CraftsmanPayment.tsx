'use client'

import { useEffect, useState } from 'react'
import { OpenDispute } from '@/components/payments/OpenDispute'
import { canDispute, PAYMENT_STAGE_LABELS, paymentStage, type EscrowState } from '@/lib/payments/stage'
import { createClient } from '@/lib/supabase/client'

/** Payment of an accepted offer. Shows nothing when the customer has not paid through LiftGO. */
export function CraftsmanPayment({ ponudbaId }: { ponudbaId: string }) {
  const [escrow, setEscrow] = useState<(EscrowState & { id: string }) | null>(null)

  const [version, setVersion] = useState(0)

  useEffect(() => {
    let current = true
    // The policies of the database return only the craftsman's own payments
    createClient()
      .from('escrow_transactions')
      .select('id, status, stripe_capture_status, stripe_release_status')
      .eq('ponudba_id', ponudbaId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) console.error('[payment] not read:', error.message)
        else if (current) setEscrow(data)
      })
    return () => { current = false }
  }, [ponudbaId, version])

  const stage = paymentStage(escrow)
  if (!escrow || stage === 'accepted') return null

  return (
    <div className="mt-4 border-t pt-4 text-sm">
      <p><span className="text-muted-foreground">Plačilo:</span> <strong>{PAYMENT_STAGE_LABELS[stage]}</strong></p>
      {stage === 'disputed' && (
        <p className="mt-1 text-muted-foreground">Sredstva ostanejo zadržana, dokler ekipa LiftGO ne odloči.</p>
      )}
      {canDispute(stage) && <OpenDispute escrowId={escrow.id} onOpened={() => setVersion((v) => v + 1)} />}
    </div>
  )
}
