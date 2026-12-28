import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ExternalProviderList } from '@/components/external-providers/ExternalProviders'

const provider = {
  registrationNumber: '1000001', businessName: 'Sintetika d.o.o.', city: 'Ljubljana', distanceKm: 0, skdCode: '43.210',
  source: 'AJPES', sourceUrl: 'https://example.test', checkedAt: '2026-12-20T00:00:00Z',
}

it('shows source, licence and a clear notice, and no way to contact, invite or open a profile', () => {
  const html = renderToStaticMarkup(<ExternalProviderList providers={[provider]} />)
  for (const text of ['Sintetika d.o.o.', 'niso partnerji LiftGO', 'AJPES', 'CC BY 4.0', '1000001']) expect(html).toContain(text)
  expect(html).not.toMatch(/<button|href="(\/|mailto:|tel:)/)
})

it('renders nothing without providers', () => {
  expect(renderToStaticMarkup(<ExternalProviderList providers={[]} />)).toBe('')
})
