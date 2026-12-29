import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { Navbar } from '@/components/navbar'
import { Button } from '@/components/ui/button'
import { EXTENSION_COOKIE, getInquiryToExtend } from '@/lib/inquiry-expiry'
import { extendInquiryAction } from './actions'

export const metadata: Metadata = {
  title: 'Podaljšanje povpraševanja - LiftGO',
  robots: { index: false, follow: false },
}

/** Opened from the notice that an open inquiry is about to be cancelled. */
export default async function ExtendInquiryPage({ searchParams }: { searchParams: Promise<{ podaljsano?: string }> }) {
  const inquiry = await getInquiryToExtend((await cookies()).get(EXTENSION_COOKIE)?.value)
  const extended = (await searchParams).podaljsano === '1'

  return (
    <>
      <Navbar />
      <main className="mx-auto max-w-lg space-y-6 px-4 py-16">
        <h1 className="text-2xl font-bold text-foreground">Podaljšanje povpraševanja</h1>
        {inquiry && <p className="rounded-lg bg-muted p-4 font-medium text-foreground">{inquiry.title}</p>}

        {!inquiry && (
          <p className="text-muted-foreground">
            Povezava ni veljavna ali je potekla. Odprite jo znova iz e-pošte. Če še vedno ne deluje, nam pišite na{' '}
            <a href="mailto:info@liftgo.net" className="text-primary hover:underline">info@liftgo.net</a>.
          </p>
        )}
        {inquiry && !inquiry.open && <p className="text-muted-foreground">To povpraševanje ni več odprto, zato ga ni mogoče podaljšati.</p>}
        {inquiry?.open && extended && <p role="status" className="text-muted-foreground">Povpraševanje je podaljšano za 30 dni.</p>}
        {inquiry?.open && !extended && (
          <form action={extendInquiryAction} className="space-y-4">
            <p className="text-muted-foreground">Povpraševanje ostane odprto še 30 dni od danes.</p>
            <Button type="submit">Podaljšaj za 30 dni</Button>
          </form>
        )}
      </main>
    </>
  )
}
