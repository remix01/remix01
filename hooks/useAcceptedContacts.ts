'use client'

import { useEffect, useState } from 'react'
import { getAcceptedContactsAction } from '@/app/actions/ponudbe'

/** Contacts of customers who accepted the signed-in craftsman's offers, by inquiry id. */
export function useAcceptedContacts(offers: { status: string; inquiryId?: string | null }[]) {
  const [contacts, setContacts] = useState<Record<string, { email: string | null; phone: string | null }>>({})
  const ids = offers.flatMap((o) => (o.status === 'sprejeta' && o.inquiryId ? [o.inquiryId] : [])).join(',')

  useEffect(() => {
    if (!ids) return
    getAcceptedContactsAction(ids.split(','))
      .then(setContacts)
      .catch((error) => console.error('[ponudbe] Contacts not loaded:', error))
  }, [ids])

  return contacts
}
