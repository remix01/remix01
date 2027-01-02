/** The button "Primerjaj ponudbe" names the request; offers never leave the browser. */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const mockDialog = jest.fn((_props: any) => null)
const mockNothing = () => null
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ createClient: jest.fn() }))
jest.mock('@/components/agents/AgentDialog', () => ({ AgentDialog: (props: any) => mockDialog(props) }))
jest.mock('@/components/narocnik/ponudbe-list', () => ({ __esModule: true, default: mockNothing }))
jest.mock('@/components/external-providers/ExternalProviders', () => ({ ExternalProviders: mockNothing }))
jest.mock('@/components/liftgo/AgentMatchResults', () => ({ AgentMatchResults: mockNothing }))
jest.mock('@/components/agent/OfferComparisonAgent', () => ({ OfferComparisonAgent: mockNothing }))
jest.mock('@/components/agent/SchedulingAssistant', () => ({ SchedulingAssistant: mockNothing }))
jest.mock('@/components/narocnik/povprasevanje-actions', () => ({ PovprasevanjeActions: mockNothing }))
jest.mock('@/components/payments/OpenDispute', () => ({ OpenDispute: mockNothing }))

import { PovprasevanjeDetailClient } from '@/app/(narocnik)/povprasevanja/[id]/client'

const render = (ponudbe: object[]) => renderToStaticMarkup(
  <PovprasevanjeDetailClient id="p1" povprasevanje={{ id: 'p1', status: 'odprto', urgency: 'nujno', title: 'Kopalnica' }} ponudbe={ponudbe}
    urgencyLabels={{}} statusLabels={{}} statusColors={{}} urgencyColors={{}} />)

it('passes only the id of the request', () => {
  render([{ id: 'a', price_estimate: 100 }, { id: 'b', price_estimate: 200 }])
  expect(mockDialog).toHaveBeenCalledTimes(1)
  expect(mockDialog.mock.calls[0][0]).toMatchObject({ agentType: 'offer_comparison', context: { povprasevanjeId: 'p1' }, triggerLabel: 'Primerjaj ponudbe' })
  expect(Object.keys(mockDialog.mock.calls[0][0].context)).toEqual(['povprasevanjeId'])
})

it('is shown from two offers on, as before', () => {
  mockDialog.mockClear()
  render([{ id: 'a' }])
  expect(mockDialog).not.toHaveBeenCalled()
})
