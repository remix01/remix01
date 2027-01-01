'use client'

import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { CheckCircle, AlertCircle, Clock, ExternalLink } from 'lucide-react'
import { fetchConnectStatus, openStripeOnboarding, type ConnectStatus } from '@/components/stripe/connect'
import type { EarningsResponseDto } from '@/lib/craftsman/earnings/types'

const BANK_STATUS: Record<string, string> = {
  paid: 'Izplačano na banko',
  in_transit: 'Na poti na banko',
  pending: 'V pripravi',
  failed: 'Ni uspelo',
  canceled: 'Preklicano',
}

interface PaymentsSectionProps {
  partnerId: string
}

interface ApiEnvelope<T> {
  ok?: boolean
  data?: T
}

function extractEarningsPayload(payload: unknown): EarningsResponseDto | null {
  if (!payload || typeof payload !== 'object') return null

  const maybeEnvelope = payload as ApiEnvelope<EarningsResponseDto>
  if (maybeEnvelope.ok && maybeEnvelope.data) {
    return maybeEnvelope.data
  }

  if (maybeEnvelope.data) {
    return maybeEnvelope.data
  }

  return payload as EarningsResponseDto
}

export function PaymentsSection({ partnerId }: PaymentsSectionProps) {
  const [data, setData] = useState<EarningsResponseDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [connect, setConnect] = useState<ConnectStatus | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState(false)

  useEffect(() => {
    const fetchEarnings = async () => {
      try {
        const response = await fetch('/api/craftsman/earnings')
        if (response.ok) {
          const payload = await response.json()
          const earnings = extractEarningsPayload(payload)
          setData(earnings)
          // Whether the registration is open, and whether Stripe has finished its check
          if (earnings && !earnings.stripeOnboardingComplete) {
            fetchConnectStatus().then(setConnect).catch((err) => console.error('Error fetching Stripe status:', err))
          }
        }
      } catch (error) {
        console.error('Error fetching earnings:', error)
      } finally {
        setLoading(false)
      }
    }

    fetchEarnings()
  }, [partnerId])

  if (loading) {
    return (
      <Card className="p-6">
        <div className="flex items-center justify-center py-8">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent"></div>
        </div>
      </Card>
    )
  }

  if (!data) {
    return (
      <Card className="p-6">
        <p className="text-muted-foreground">Napaka pri nalaganju podatkov o plačilih.</p>
      </Card>
    )
  }

  const handleConnect = async () => {
    setConnecting(true)
    setConnectError(false)
    try {
      await openStripeOnboarding()
    } catch (error) {
      console.error('Error opening Stripe:', error)
      setConnectError(true)
    } finally {
      setConnecting(false)
    }
  }

  const stripeReady = connect?.isComplete ?? data.stripeOnboardingComplete
  const inReview = !stripeReady && !!connect?.hasAccount && !connect.needsInfo

  const getStripeStatus = () => {
    if (!data.stripeAccountId) {
      return { label: 'Ni povezano', icon: AlertCircle, color: 'text-muted-foreground' }
    }
    if (inReview) {
      return { label: 'Stripe preverja vaše podatke', icon: Clock, color: 'text-yellow-600' }
    }
    if (!stripeReady) {
      return { label: 'Onboarding v teku', icon: Clock, color: 'text-yellow-600' }
    }
    return { label: 'Aktivno ✓', icon: CheckCircle, color: 'text-green-600' }
  }

  const stripeStatus = getStripeStatus()
  const StatusIcon = stripeStatus.icon

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('sl-SI', {
      style: 'currency',
      currency: 'EUR',
    }).format(amount)
  }

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('sl-SI', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    })
  }

  return (
    <div className="space-y-6">
      {/* Stripe Account Status */}
      <Card className="p-6">
        <h3 className="text-lg font-semibold mb-4">Stripe račun</h3>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <StatusIcon className={`h-5 w-5 ${stripeStatus.color}`} />
            <span className={`font-medium ${stripeStatus.color}`}>
              {stripeStatus.label}
            </span>
          </div>
          <div className="flex gap-2">
            {connect?.onboardingEnabled && !stripeReady && !inReview && (
              <Button size="sm" onClick={handleConnect} disabled={connecting}>
                {connecting ? 'Odpiram Stripe ...' : data.stripeAccountId ? 'Nadaljuj registracijo' : 'Poveži Stripe'}
              </Button>
            )}
            {stripeReady && data.stripeAccountId && (
              <Button size="sm" variant="outline" asChild>
                <a
                  href="https://connect.stripe.com/express_login"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2"
                >
                  Odpri Stripe Dashboard
                  <ExternalLink className="h-4 w-4" />
                </a>
              </Button>
            )}
          </div>
        </div>
        {connectError && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            Registracije pri Stripe ni bilo mogoče odpreti. Poskusite znova ali kontaktirajte podporo.
          </p>
        )}
      </Card>

      {/* Earnings Statistics */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-6">
          <p className="text-sm text-muted-foreground">Ta mesec zasluženo</p>
          <p className="text-2xl font-bold mt-2">
            {formatCurrency(data.statistics.thisMonthEarnings)}
          </p>
        </Card>
        <Card className="p-6">
          <p className="text-sm text-muted-foreground">Skupaj zasluženo</p>
          <p className="text-2xl font-bold mt-2">
            {formatCurrency(data.statistics.totalEarnings)}
          </p>
        </Card>
        <Card className="p-6">
          <p className="text-sm text-muted-foreground">Plačanih naročil</p>
          <p className="text-2xl font-bold mt-2">
            {data.statistics.paidOrdersCount}
          </p>
        </Card>
        <Card className="p-6">
          <p className="text-sm text-muted-foreground">V hrambi pri LiftGO</p>
          <p className="text-2xl font-bold mt-2">
            {formatCurrency(data.statistics.pendingPayouts)}
          </p>
        </Card>
      </div>

      {/* Recent Payouts Table */}
      <Card className="p-6">
        <h3 className="text-lg font-semibold mb-4">Nakazila na vaš Stripe račun</h3>
        {data.recentPayouts.length === 0 ? (
          <p className="text-muted-foreground text-center py-8">
            Še nimate nakazil.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b">
                  <th className="text-left py-3 px-4 text-sm font-medium text-muted-foreground">
                    Datum
                  </th>
                  <th className="text-left py-3 px-4 text-sm font-medium text-muted-foreground">
                    Znesek
                  </th>
                  <th className="text-left py-3 px-4 text-sm font-medium text-muted-foreground">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.recentPayouts.map((payout) => (
                  <tr key={payout.id} className="border-b last:border-0">
                    <td className="py-3 px-4 text-sm">
                      {formatDate(payout.created_at)}
                    </td>
                    <td className="py-3 px-4 text-sm font-medium">
                      {formatCurrency(payout.amount)}
                    </td>
                    <td className="py-3 px-4">
                      <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-1 text-xs font-medium text-green-700 dark:bg-green-900/20 dark:text-green-400">
                        <CheckCircle className="h-3 w-3" />
                        Nakazano na Stripe
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Stripe pays out to the bank on its own schedule */}
      <Card className="p-6">
        <h3 className="text-lg font-semibold mb-4">Izplačila na bančni račun</h3>
        {!data.bankPayouts?.length ? (
          <p className="text-muted-foreground text-center py-8">
            {data.bankPayouts ? 'Stripe še ni izvedel izplačila na vaš bančni račun.' : 'Podatkov Stripe trenutno ni mogoče prebrati.'}
          </p>
        ) : (
          <ul>
            {data.bankPayouts.map((payout) => (
              <li key={payout.id} className="flex flex-wrap justify-between gap-2 border-b py-3 px-4 text-sm last:border-0">
                <span>{formatDate(payout.arrival_date)}</span>
                <span className="font-medium">{formatCurrency(payout.amount)}</span>
                <span className="text-muted-foreground">{BANK_STATUS[payout.status] ?? payout.status}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}
