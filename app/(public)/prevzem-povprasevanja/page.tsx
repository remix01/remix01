import type { Metadata } from 'next'
import Link from 'next/link'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { Navbar } from '@/components/navbar'
import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/server'
import { getGuestClaim, maskEmail } from '@/lib/guest-inquiry/claim'
import { GUEST_CLAIM_PATH, GUEST_LINK_COOKIE } from '@/lib/guest-inquiry/link'
import { claimInquiryAction, switchAccountAction } from './actions'

export const metadata: Metadata = {
  title: 'Ponudba za vaše povpraševanje - LiftGO',
  robots: { index: false, follow: false },
}

/** A guest arrives here from the offer email, signs in and links the inquiry to the account. */
export default async function GuestClaimPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const claim = await getGuestClaim((await cookies()).get(GUEST_LINK_COOKIE)?.value, user)

  if (claim.state === 'linked' && (claim.mine || !user)) redirect(`/povprasevanja/${claim.inquiryId}`)

  return (
    <>
      <Navbar />
      <main className="mx-auto max-w-lg space-y-6 px-4 py-16">
        <h1 className="text-2xl font-bold text-foreground">Ponudba za vaše povpraševanje</h1>
        {'inquiry' in claim && <p className="rounded-lg bg-muted p-4 font-medium text-foreground">{claim.inquiry.title}</p>}

        {claim.state === 'invalid' && (
          <p className="text-muted-foreground">
            Povezava ni veljavna ali je potekla. Odprite jo znova iz e-pošte. Če še vedno ne deluje, nam pišite na{' '}
            <a href="mailto:info@liftgo.net" className="text-primary hover:underline">info@liftgo.net</a>.
          </p>
        )}

        {claim.state === 'sign_in' && (
          <>
            <p className="text-muted-foreground">
              Za pregled in sprejem ponudbe se prijavite ali registrirajte z naslovom{' '}
              <strong className="text-foreground">{maskEmail(claim.inquiry.email)}</strong>, na katerega ste prejeli obvestilo.
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Button asChild><Link href={`/registracija?redirect=${GUEST_CLAIM_PATH}`}>Registracija</Link></Button>
              <Button asChild variant="outline"><Link href={`/prijava?redirect=${GUEST_CLAIM_PATH}`}>Že imam račun</Link></Button>
            </div>
          </>
        )}

        {claim.state === 'ready' && (
          <form action={claimInquiryAction} className="space-y-4">
            <p className="text-muted-foreground">
              Povpraševanje bomo dodali vašemu računu <strong className="text-foreground">{user?.email}</strong>. Nato lahko pregledate in sprejmete ponudbo.
            </p>
            <Button type="submit">Poglej ponudbo</Button>
          </form>
        )}

        {(claim.state === 'wrong_account' || claim.state === 'not_customer' || claim.state === 'linked') && (
          <form action={switchAccountAction} className="space-y-4">
            <p className="text-muted-foreground">
              Prijavljeni ste kot <strong className="text-foreground">{user?.email}</strong>.{' '}
              {claim.state === 'wrong_account' && `Povpraševanje je bilo oddano z naslovom ${maskEmail(claim.inquiry.email)}. Prijavite se s tem naslovom.`}
              {claim.state === 'not_customer' && 'S tem računom ponudb ne morete sprejemati. Potrebujete račun naročnika. Če ste povpraševanje oddali z istim naslovom, nam pišite na info@liftgo.net.'}
              {claim.state === 'linked' && 'Povpraševanje je že dodano drugemu računu.'}
            </p>
            <Button type="submit" variant="outline">Prijava z drugim računom</Button>
          </form>
        )}
      </main>
    </>
  )
}
