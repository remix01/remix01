import { getPartnerMobileMoreNav, partnerMobilePrimaryNav } from '@/components/partner/nav-config'

const GENERATOR = '/partner-dashboard/offers/generate'

it('»Ponudbe« opens the offers, not the PRO generator', () => {
  expect(partnerMobilePrimaryNav.find((link) => link.label === 'Ponudbe')?.href).toBe('/partner-dashboard?tab=offers#ponudbe')
})

it('offers the generator to PRO only', () => {
  expect(getPartnerMobileMoreNav('start').map((link) => link.href)).not.toContain(GENERATOR)
  expect(getPartnerMobileMoreNav('pro').map((link) => link.href)).toContain(GENERATOR)
})

it.each(['start', 'pro'] as const)('leads to the portfolio on the %s plan', (tier) => {
  expect(getPartnerMobileMoreNav(tier).map((link) => link.href)).toContain('/obrtnik/portfolio')
})
