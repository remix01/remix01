'use client'

import { useEffect, useState } from 'react'
import { Phone } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'

/**
 * Number on the public profile, only while the craftsman shows it. Read in the browser on every
 * visit, so a hidden number does not stay in a stored copy of the page.
 */
export function PublicPhoneLink({ craftsmanId, className }: { craftsmanId: string; className?: string }) {
  const [found, setFound] = useState<{ craftsmanId: string; phone: string | null } | null>(null)

  useEffect(() => {
    let current = true
    createClient()
      .rpc('public_phone', { p_craftsman_id: craftsmanId })
      .then(({ data, error }) => {
        if (error) console.error('[public-phone] Load failed:', error.message)
        else if (current) setFound({ craftsmanId, phone: data })
      })
    return () => { current = false }
  }, [craftsmanId])

  const phone = found?.craftsmanId === craftsmanId ? found.phone : null
  if (!phone) return null
  return (
    <a href={`tel:${phone}`} className={className}>
      <Phone className="h-5 w-5 flex-shrink-0" />
      <span>{phone}</span>
    </a>
  )
}
