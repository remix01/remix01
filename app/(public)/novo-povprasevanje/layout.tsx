import type { Metadata } from 'next'
import NarocnikLayout from '@/app/(narocnik)/layout'
import { Navbar } from '@/components/navbar'
import { createClient } from '@/lib/supabase/server'

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

/**
 * The form is public: visitors fill it in first and sign in only when they submit.
 * It stays outside (narocnik) because that layout sends every guest to /prijava.
 * Customers who are signed in still get their portal around it.
 */
export default async function NovoPovprasevanjeLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (user) return <NarocnikLayout>{children}</NarocnikLayout>

  return (
    <>
      <Navbar />
      <main>{children}</main>
    </>
  )
}
