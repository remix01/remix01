'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { dodeliKategorijo } from '@/app/admin/actions'

interface Props {
  inquiryId: string
  categories: { id: string; name: string }[]
}

export function DodeliKategorijo({ inquiryId, categories }: Props) {
  const router = useRouter()
  const [categoryId, setCategoryId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const assign = () => startTransition(async () => {
    setError(null)
    try {
      const result = await dodeliKategorijo(inquiryId, categoryId)
      if (result.success) router.refresh()
      else setError(result.error ?? 'Kategorije ni bilo mogoče dodeliti.')
    } catch {
      setError('Kategorije ni bilo mogoče dodeliti.')
    }
  })

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <select
        aria-label="Kategorija"
        value={categoryId}
        onChange={(e) => setCategoryId(e.target.value)}
        className="rounded-lg border border-border bg-card px-2 py-1 text-sm text-foreground"
      >
        <option value="">Izberite kategorijo</option>
        {categories.map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
      </select>
      <Button type="button" size="sm" onClick={assign} disabled={!categoryId || pending}>
        {pending ? 'Dodeljujem...' : 'Dodeli kategorijo'}
      </Button>
      {error && <p className="w-full text-xs text-red-600">{error}</p>}
    </div>
  )
}
