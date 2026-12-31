'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

const MIN = 10
const MAX = 1000

/** For the customer and the craftsman: stops the payout until an admin decides. */
export function OpenDispute({ escrowId, onOpened }: { escrowId: string; onOpened: () => void }) {
  const fieldId = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setSending(true)
    setFailed(false)
    try {
      const response = await fetch('/api/escrow/dispute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ escrowId, reason: reason.trim() }),
      })
      // 409: the other party has opened it meanwhile
      if (!response.ok && response.status !== 409) throw new Error(`HTTP ${response.status}`)
      setOpen(false)
      onOpened()
    } catch (err) {
      console.error('[dispute] not opened:', err)
      setFailed(true)
    } finally {
      setSending(false)
    }
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => setOpen(true)}>
        Prijavi težavo in zadrži plačilo
      </Button>
    )
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-3 rounded-lg border bg-background p-4 text-foreground">
      <label htmlFor={fieldId} className="block text-sm font-medium">Kaj je narobe?</label>
      <Textarea
        id={fieldId}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        minLength={MIN}
        maxLength={MAX}
        rows={4}
        required
      />
      <p className="text-xs text-muted-foreground">
        Najmanj {MIN} znakov. Plačilo ostane zadržano, dokler ekipa LiftGO ne odloči, ali ga vrne stranki ali nakaže mojstru.
      </p>
      {failed && <p role="alert" className="text-sm text-destructive">Spora ni bilo mogoče odpreti. Osvežite stran in poskusite znova.</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={sending || reason.trim().length < MIN}>
          {sending ? 'Pošiljam...' : 'Odpri spor'}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={sending}>Prekliči</Button>
      </div>
    </form>
  )
}
