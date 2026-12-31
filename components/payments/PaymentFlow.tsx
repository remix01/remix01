"use client"

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { loadStripe, type Stripe } from '@stripe/stripe-js'
import {
  Elements,
  PaymentElement,
  useStripe,
  useElements,
} from '@stripe/react-stripe-js'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { CheckCircle2, Info, Loader2, ShieldCheck } from 'lucide-react'
import { PAYMENT_STAGE_CUSTOMER_TEXT, PAYMENT_STAGE_LABELS } from '@/lib/payments/stage'
import type { CheckoutView } from '@/lib/services/paymentService'

const publishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
// Stripe.js is loaded only when the customer decides to pay
let stripePromise: Promise<Stripe | null> | undefined
const getStripe = () => (stripePromise ??= loadStripe(publishableKey!).catch((err) => {
  stripePromise = undefined
  throw err
}))

const CONNECTION_ERROR = 'Povezava je bila prekinjena. Poskusite znova; ista ponudba se ne more plačati dvakrat.'
/** How often the page asks the server for the result, every 2 seconds */
const MAX_CHECKS = 10

const euros = (cents: number) =>
  new Intl.NumberFormat('sl-SI', { style: 'currency', currency: 'EUR' }).format(cents / 100)

interface PaymentFlowProps {
  ponudbaId: string
  povprasevanjeId: string
  /** From the server; null when the state could not be read */
  checkout: CheckoutView | null
}

export function PaymentFlow({ ponudbaId, povprasevanjeId, checkout }: PaymentFlowProps) {
  const router = useRouter()
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [clientSecret, setClientSecret] = useState<string | null>(null)
  const [stripe, setStripe] = useState<Stripe | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [checks, setChecks] = useState(0)
  const content = useRef<HTMLDivElement>(null)

  const amountCents = checkout?.amountCents
  // One key per offer and price: repeated clicks are the same request
  const requestKey = useMemo(() => ({ ponudbaId, amountCents, key: undefined as string | undefined }), [ponudbaId, amountCents])
  const payable = checkout?.state === 'open' || checkout?.state === 'started'

  // Only the server says that the card is authorised, so ask it until it does
  const waiting = step === 3 && payable && checks < MAX_CHECKS
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => {
      setChecks((n) => n + 1)
      router.refresh()
    }, checks === 0 ? 0 : 2000)
    return () => clearTimeout(timer)
  }, [waiting, checks, router])

  // Screen readers and keyboards follow the step
  const firstRender = useRef(true)
  useEffect(() => {
    if (firstRender.current) firstRender.current = false
    else content.current?.focus()
  }, [step, payable])

  const openPayment = async () => {
    if (loading) return
    setLoading(true)
    setError(null)
    try {
      requestKey.key ??= crypto.randomUUID()
      const response = await fetch('/api/payments/create-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey.key },
        body: JSON.stringify({ ponudbaId, amountCents }),
        signal: AbortSignal.timeout(30_000),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.clientSecret) {
        setError(data?.error ?? 'Plačila ni bilo mogoče začeti. Poskusite znova.')
        // Paid in another tab, changed price ...: show the present state
        if (response.status === 409) router.refresh()
        return
      }
      const loaded = await getStripe()
      if (!loaded) throw new Error('Stripe.js not loaded')
      setStripe(loaded)
      setClientSecret(data.clientSecret)
      setStep(2)
    } catch {
      setError(CONNECTION_ERROR)
    } finally {
      setLoading(false)
    }
  }

  const checkAgain = () => {
    setChecks(0)
    setStep(3)
    router.refresh()
  }

  const result = checkout && !payable ? checkout : null
  const position = result ? (result.state === 'blocked' ? 1 : 4) : step

  return (
    <div className="mx-auto max-w-2xl">
      {/* Stepper */}
      <ol className="mb-8 flex items-center justify-between" aria-label="Koraki plačila">
        {['Pregled', 'Kartica', 'Preverjanje', 'Rezervacija'].map((label, i) => (
          <li key={label} className="flex items-center" aria-current={position === i + 1 ? 'step' : undefined}>
            <span className="sr-only">{label}</span>
            <span
              aria-hidden
              className={`flex h-10 w-10 items-center justify-center rounded-full ${
                position >= i + 1 ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground'
              }`}
            >
              {position > i + 1 ? <CheckCircle2 className="h-5 w-5" /> : i + 1}
            </span>
            {i < 3 && <span aria-hidden className={`h-1 w-10 sm:w-24 ${position > i + 1 ? 'bg-primary' : 'bg-background'}`} />}
          </li>
        ))}
      </ol>

      <div ref={content} tabIndex={-1} className="outline-none">
        {!checkout ? (
          <Card>
            <CardHeader>
              <CardTitle>Stanja plačila ni mogoče preveriti</CardTitle>
              <CardDescription>Ne plačujte ponovno, dokler stanje ni znano.</CardDescription>
            </CardHeader>
            <CardFooter>
              <Button onClick={() => router.refresh()} className="w-full" size="lg">Preveri znova</Button>
            </CardFooter>
          </Card>
        ) : result ? (
          <PaymentResult checkout={result} povprasevanjeId={povprasevanjeId} />
        ) : step === 1 ? (
          <Card>
            <CardHeader>
              <CardTitle>Pregled naročila</CardTitle>
              <CardDescription>Preverite podrobnosti pred plačilom</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {checkout.expired && (
                <Notice>Prejšnja rezervacija je potekla ali bila preklicana. Sredstev nismo prevzeli, zato lahko plačate znova.</Notice>
              )}
              {checkout.state === 'started' && <Notice>Plačilo ste že začeli, a še ni dokončano. Nadaljujete lahko tam, kjer ste ostali.</Notice>}
              <Details checkout={checkout} />
              <Alert>
                <ShieldCheck className="h-4 w-4" />
                <AlertDescription>
                  Znesek najprej samo rezerviramo na vaši kartici. Mojstru ga nakažemo šele, ko potrdite opravljeno delo.
                  Če delo traja dlje, sredstva pred potekom rezervacije prevzame in hrani LiftGO.
                </AlertDescription>
              </Alert>
            </CardContent>
            <CardFooter className="flex flex-col gap-2">
              {error && <ErrorMessage text={error} />}
              {publishableKey ? (
                <Button onClick={openPayment} disabled={loading} aria-busy={loading} className="w-full" size="lg">
                  {loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Pripravljamo plačilo...</> : 'Nadaljuj na plačilo'}
                </Button>
              ) : <ErrorMessage text="Plačilo s kartico trenutno ni na voljo." />}
            </CardFooter>
          </Card>
        ) : step === 2 && clientSecret ? (
          <Elements stripe={stripe} options={{ clientSecret, locale: 'sl' }}>
            <PaymentStep
              checkout={checkout}
              returnUrl={`/api/payments/return/${povprasevanjeId}`}
              error={error}
              onError={setError}
              onSubmitted={checkAgain}
              onCancel={() => { setError(null); setStep(1); router.refresh() }}
            />
          </Elements>
        ) : (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-12 text-center" role="status">
              {waiting ? (
                <>
                  <Loader2 className="h-16 w-16 animate-spin text-primary" />
                  <p className="mt-4 text-lg font-medium">Preverjamo plačilo pri Stripu...</p>
                  <p className="mt-2 text-sm text-muted-foreground">Prosimo počakajte</p>
                </>
              ) : (
                <>
                  <p className="text-lg font-medium">Rezervacija še ni potrjena</p>
                  <p className="mt-2 text-sm text-muted-foreground">Stanje lahko preverite znova ali se vrnete na začetek. Ista ponudba se ne more plačati dvakrat.</p>
                  <div className="mt-6 flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
                    <Button onClick={checkAgain}>Preveri znova</Button>
                    <Button variant="outline" onClick={() => setStep(1)}>Nazaj na pregled</Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  )
}

function PaymentResult({ checkout, povprasevanjeId }: { checkout: CheckoutView; povprasevanjeId: string }) {
  const { state } = checkout
  if (state === 'open' || state === 'started') return null
  const safe = state === 'authorised' || state === 'held' || state === 'waiting' || state === 'transferred'
  return (
    <Card>
      <CardHeader className="items-center text-center">
        {safe && <CheckCircle2 className="mx-auto h-14 w-14 text-green-600" aria-hidden />}
        <CardTitle className="text-xl">
          {state === 'blocked' ? 'Plačilo še ni mogoče' : state === 'authorised' ? 'Znesek je rezerviran na vaši kartici' : PAYMENT_STAGE_LABELS[state]}
        </CardTitle>
        <CardDescription role="status">
          {state === 'blocked' ? checkout.reason
            : state === 'authorised' ? 'Plačilo še ni dokončano. Ko potrdite opravljeno delo, znesek prevzamemo in nakažemo mojstru.'
            : PAYMENT_STAGE_CUSTOMER_TEXT[state]}
        </CardDescription>
      </CardHeader>
      {state !== 'blocked' && <CardContent><Details checkout={checkout} /></CardContent>}
      <CardFooter>
        <Button asChild className="w-full" size="lg">
          <Link href={`/povprasevanja/${povprasevanjeId}`}>Nazaj na povpraševanje</Link>
        </Button>
      </CardFooter>
    </Card>
  )
}

function Details({ checkout }: { checkout: CheckoutView }) {
  return (
    <dl className="space-y-4">
      <div>
        <dt className="text-sm text-muted-foreground">Naslov projekta</dt>
        <dd className="break-words font-medium">{checkout.title}</dd>
      </div>
      <div>
        <dt className="text-sm text-muted-foreground">Izvajalec</dt>
        <dd className="break-words font-medium">{checkout.craftsmanName}</dd>
      </div>
      <div className="space-y-2 border-t pt-4 text-sm">
        <Row label="Za mojstra" value={checkout.payoutCents} />
        <Row label="Provizija LiftGO (vključena v ceno)" value={checkout.commissionCents} />
        <div className="flex justify-between gap-4 pt-2 text-lg font-bold">
          <dt>Skupaj</dt>
          <dd>{euros(checkout.amountCents)}</dd>
        </div>
        {checkout.isEstimate && <p className="text-muted-foreground">Mojster je ceno v ponudbi označil kot oceno. Rezerviran bo prikazani znesek.</p>}
      </div>
    </dl>
  )
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between gap-4 text-muted-foreground">
      <dt>{label}</dt>
      <dd>{euros(value)}</dd>
    </div>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return <Alert><Info className="h-4 w-4" /><AlertDescription>{children}</AlertDescription></Alert>
}

function ErrorMessage({ text }: { text: string }) {
  return <Alert variant="destructive" className="w-full"><AlertDescription>{text}</AlertDescription></Alert>
}

function PaymentStep({
  checkout, returnUrl, error, onError, onSubmitted, onCancel,
}: {
  checkout: CheckoutView
  returnUrl: string
  error: string | null
  onError: (error: string | null) => void
  onSubmitted: () => void
  onCancel: () => void
}) {
  const stripe = useStripe()
  const elements = useElements()
  const [isProcessing, setIsProcessing] = useState(false)
  const [ready, setReady] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!stripe || !elements || isProcessing) return

    setIsProcessing(true)
    onError(null)
    try {
      const { error } = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: `${window.location.origin}${returnUrl}` },
        redirect: 'if_required',
      })
      // Declined card, cancelled 3-D Secure, missing data: the same payment can be tried again
      if (error && error.type !== 'api_connection_error' && error.type !== 'api_error' && error.code !== 'payment_intent_unexpected_state') {
        onError(error.message ?? 'Kartica ni bila potrjena. Poskusite znova.')
        setIsProcessing(false)
        return
      }
    } catch {
      // The answer was lost; Stripe may have the authorisation
    }
    // Neither "no error" nor a lost answer says what happened: the server asks Stripe
    onSubmitted()
  }

  return (
    <form onSubmit={handleSubmit}>
      <Card>
        <CardHeader>
          <CardTitle>Podatki za plačilo</CardTitle>
          <CardDescription>Vnesite podatke vaše kartice</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex justify-between gap-4 rounded-lg border p-4 font-bold">
            <span>Znesek za rezervacijo</span>
            <span>{euros(checkout.amountCents)}</span>
          </div>
          {!ready && <p role="status" className="flex items-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Nalagamo obrazec za kartico...</p>}
          <PaymentElement
            onReady={() => setReady(true)}
            onLoadError={() => { setReady(true); onError('Obrazca za kartico ni bilo mogoče naložiti. Vrnite se in poskusite znova.') }}
          />
          <Alert>
            <ShieldCheck className="h-4 w-4" />
            <AlertDescription className="text-xs">
              Podatke o kartici obdela Stripe. LiftGO nima dostopa do številke vaše kartice.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-col gap-2">
          {error && <ErrorMessage text={error} />}
          <Button type="submit" disabled={!stripe || !ready || isProcessing} aria-busy={isProcessing} className="w-full" size="lg">
            {isProcessing ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Potrjujemo...</> : `Rezerviraj ${euros(checkout.amountCents)}`}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={isProcessing} className="w-full">Prekliči</Button>
        </CardFooter>
      </Card>
    </form>
  )
}
