const { describe, it, expect } = require('@jest/globals')
const fs = require('fs')
const path = require('path')

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

const ROUTE = 'app/api/craftsman/earnings/route.ts'
const SERVICE = 'lib/craftsman/earnings/service.ts'
const TYPES = 'lib/craftsman/earnings/types.ts'
const PAYMENTS_SECTION = 'components/partner/payments-section.tsx'

const routeSource = read(ROUTE)
const serviceSource = read(SERVICE)
const typesSource = read(TYPES)
const paymentsSource = read(PAYMENTS_SECTION)

describe('Craftsman earnings route/service contract', () => {
  it('success response delegates to service and returns canonical envelope', () => {
    expect(routeSource).toMatch(/earningsService\.getCraftsmanEarnings\(/)
    expect(routeSource).toMatch(/return ok\(data\)/)
  })

  it('unauthorized response remains explicit', () => {
    expect(routeSource).toMatch(/if \(authError \|\| !user\) \{\s*return fail\('UNAUTHORIZED', 'Unauthorized', 401\)/)
  })

  it('empty payouts state is preserved as [] in DTO response', () => {
    expect(serviceSource).toContain('const payoutList: EarningsPayoutDto[] = []')
    expect(serviceSource).toContain('recentPayouts: payoutList.slice(0, 10)')
  })

  it('response DTO shape is explicit and consumed by PaymentsSection without any', () => {
    expect(typesSource).toMatch(/export interface EarningsResponseDto/)
    expect(typesSource).toMatch(/export interface EarningsPayoutDto/)
    expect(paymentsSource).toMatch(/useState<EarningsResponseDto \| null>/)
    expect(paymentsSource).not.toMatch(/useState<any>/)
    expect(paymentsSource).not.toMatch(/\(payout: any\)/)
  })

  it('only confirmed escrow transfers enter earnings and the UI limit never applies to totals', () => {
    expect(serviceSource).toContain("ledger<Escrow>('escrow_transactions'")
    expect(serviceSource).toContain("ledger<Commission>('commission_logs'")
    expect(serviceSource).not.toContain(".from('ponudbe')")
    expect(serviceSource).not.toContain(".from('payouts')")
    expect(serviceSource).toContain('log.stripe_transfer_id !== row.stripe_transfer_id')
    expect(serviceSource).toContain('total += net')
    expect(serviceSource).toContain('rows.size < total')
  })
})
