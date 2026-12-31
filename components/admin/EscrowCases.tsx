'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { PAYMENT_STAGE_LABELS } from '@/lib/payments/stage'
import type { EscrowCase } from '@/lib/services/escrowReview'

type Resolution = 'full_refund' | 'release_to_partner'

const euros = (cents: number) => new Intl.NumberFormat('sl-SI', { style: 'currency', currency: 'EUR' }).format(cents / 100)

export function EscrowCases({ cases, canDecide }: { cases: EscrowCase[]; canDecide: boolean }) {
  if (!cases.length) return <Card className="p-8 text-center text-muted-foreground">Ni odprtih sporov.</Card>
  return <div className="space-y-4">{cases.map((item) => <Case key={item.id} item={item} canDecide={canDecide} />)}</div>
}

function Case({ item, canDecide }: { item: EscrowCase; canDecide: boolean }) {
  const router = useRouter()
  const [notes, setNotes] = useState('')
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const decide = async (resolution: Resolution) => {
    const action = resolution === 'full_refund'
      ? `vrniti ${euros(item.amountCents)} stranki`
      : `nakazati ${euros(item.payoutCents)} mojstru`
    if (!confirm(`Želite ${action}? Odločitve ni mogoče razveljaviti.`)) return
    setSending(true)
    setMessage(null)
    try {
      const response = await fetch('/api/admin/escrow/resolve-dispute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ escrowId: item.id, resolution, adminNotes: notes.trim() }),
      })
      const body = await response.json()
      setMessage(body.warning ?? body.message ?? (response.ok ? 'Odločitev je izvedena.' : 'Odločitve ni bilo mogoče izvesti.'))
    } catch (err) {
      console.error('[admin] dispute not resolved:', err)
      setMessage('Izid ni znan. Pred ponovitvijo preverite stanje.')
    } finally {
      setSending(false)
      router.refresh()
    }
  }

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{item.title}</h2>
          <p className="text-sm text-muted-foreground">{item.customer} · {item.craftsman}</p>
        </div>
        <Badge variant={item.stage === 'review' ? 'destructive' : 'secondary'}>{PAYMENT_STAGE_LABELS[item.stage]}</Badge>
      </div>
      <p className="text-sm">Plačilo: <strong>{euros(item.amountCents)}</strong>, delež mojstra: <strong>{euros(item.payoutCents)}</strong></p>
      {item.dispute && (
        <div className="text-sm">
          <p className="text-muted-foreground">
            Spor je {new Date(item.dispute.createdAt).toLocaleDateString('sl-SI')} odprl {item.dispute.openedBy === 'obrtnik' ? 'mojster' : 'naročnik'}:
          </p>
          <p className="whitespace-pre-wrap">{[item.dispute.reason, item.dispute.description].filter(Boolean).join('\n\n')}</p>
        </div>
      )}
      {/* Without a record the customer's bank may have opened it, or saving it was interrupted */}
      {item.open && !item.dispute && <p className="text-sm">Spor nima zapisa. Pred odločitvijo v Stripu preverite, ali je banka plačilo že razveljavila.</p>}
      {item.note && <p className="rounded bg-muted p-3 text-sm">{item.note}</p>}
      {item.stage === 'review' && !item.open && (
        <p className="text-sm text-muted-foreground">Preverite stanje v Stripu. Denarja ne označite kot vrnjenega, dokler Stripe tega ne potrdi.</p>
      )}
      {item.open && canDecide && (
        <div className="space-y-3">
          <Textarea aria-label="Obrazložitev odločitve" placeholder="Obrazložitev odločitve" value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={sending || !notes.trim()} onClick={() => decide('full_refund')}>Vrni stranki</Button>
            <Button size="sm" variant="outline" disabled={sending || !notes.trim()} onClick={() => decide('release_to_partner')}>Nakaži mojstru</Button>
          </div>
        </div>
      )}
      {item.open && !canDecide && <p className="text-sm text-muted-foreground">O denarju lahko odloči samo finančni ali glavni administrator.</p>}
      {message && <p role="status" className="text-sm font-medium">{message}</p>}
    </Card>
  )
}
