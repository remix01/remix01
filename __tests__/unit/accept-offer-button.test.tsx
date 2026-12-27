import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/app/actions/ponudbe', () => ({ acceptPonudbaAction: jest.fn() }))
jest.mock('@/components/customer/AIOfferAnalysisCard', () => ({ AIOfferAnalysisCard: () => null }))

import PonudbeList from '@/components/narocnik/ponudbe-list'

const offer = (id: string, status: string, obrtnik_id = 'm1') =>
  ({ id, status, obrtnik_id, message: 'Opis', price_type: 'ocena', price_estimate: 100 }) as any

const buttons = (offers: any[], status: string, assigned: string | null = null) =>
  renderToStaticMarkup(
    <PonudbeList ponudbe={offers} povprasevanjeId="p1" povprasevanjeStatus={status as any} assignedObrtnikId={assigned} />
  ).split('Sprejmi ponudbo').length - 1

describe('craftsman contact', () => {
  const profile = { email: 'mojster@example.com', phone: '041 123 456' }
  const html = (status: string) =>
    renderToStaticMarkup(
      <PonudbeList ponudbe={[{ ...offer('a', status), obrtnik: { business_name: 'Mojster', profile } }]} povprasevanjeId="p1" povprasevanjeStatus="v_teku" />
    )

  it('is shown on the accepted offer', () => {
    expect(html('sprejeta')).toContain('href="mailto:mojster@example.com"')
    expect(html('sprejeta')).toContain('href="tel:041123456"')
  })

  it('is not shown on other offers', () => {
    expect(html('poslana')).not.toMatch(/mojster@|041/)
    expect(html('zavrnjena')).not.toMatch(/mojster@|041/)
  })
})

describe('customer accept button', () => {
  it('shows for every sent offer on an open inquiry', () => {
    expect(buttons([offer('a', 'poslana'), offer('b', 'poslana', 'm2')], 'odprto')).toBe(2)
  })

  it('shows only for the assigned craftsman on a direct request', () => {
    const offers = [offer('a', 'poslana', 'm1'), offer('b', 'poslana', 'm2')]
    expect(buttons(offers, 'dodeljeno', 'm2')).toBe(1)
    expect(buttons(offers, 'dodeljeno', null)).toBe(0)
  })

  it.each(['v_teku', 'zakljuceno', 'preklicano'])('is hidden when the inquiry is %s', (status) => {
    expect(buttons([offer('a', 'poslana')], status, 'm1')).toBe(0)
  })

  it.each(['draft', 'sprejeta', 'zavrnjena', 'umaknjena'])('is hidden when the offer is %s', (status) => {
    expect(buttons([offer('a', status)], 'odprto')).toBe(0)
  })
})
