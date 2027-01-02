import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getPovprasevanje } from '@/lib/dal/povprasevanja'
import { getPonudbeForPovprasevanje } from '@/lib/dal/ponudbe'
import { isCustomerCheckoutEnabled } from '@/lib/payments/liveGuard'
import { paymentService, type CheckoutView } from '@/lib/services/paymentService'
import { ServiceError } from '@/lib/services/serviceError'
import { PaymentFlow } from '@/components/payments/PaymentFlow'
import { Button } from '@/components/ui/button'

export const metadata: Metadata = { title: 'Plačilo ponudbe | LiftGO', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

/**
 * Payment of the accepted offer. The state always comes from the server, which asks Stripe;
 * nothing in the address is read, because a return address proves nothing.
 */
export default async function PaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/prijava')

  const inquiry = `/povprasevanja/${id}`
  if (!isCustomerCheckoutEnabled()) redirect(inquiry)

  const povprasevanje = await getPovprasevanje(id)
  if (!povprasevanje || povprasevanje.narocnik_id !== user.id) notFound()
  const accepted = (await getPonudbeForPovprasevanje(id)).find((p) => p.status === 'sprejeta')
  if (!accepted) redirect(inquiry)

  let checkout: CheckoutView | null = null
  try {
    checkout = await paymentService.getCheckout(user.id, accepted.id)
  } catch (err) {
    if (err instanceof ServiceError && [403, 404].includes(err.statusCode)) notFound()
    console.error('[placilo] payment state not read:', err instanceof ServiceError ? err.code : 'UNKNOWN')
  }

  return (
    // Room below, so that the cookie notice never covers the button
    <div className="min-h-screen bg-muted px-4 pb-52 pt-8">
      <div className="mx-auto max-w-2xl">
        <Button asChild variant="outline" size="sm" className="mb-4">
          <Link href={inquiry}>Nazaj na povpraševanje</Link>
        </Button>
        <h1 className="mb-6 text-2xl font-bold text-foreground sm:text-3xl">Plačilo ponudbe</h1>
        <PaymentFlow ponudbaId={accepted.id} povprasevanjeId={id} checkout={checkout} />
      </div>
    </div>
  )
}
