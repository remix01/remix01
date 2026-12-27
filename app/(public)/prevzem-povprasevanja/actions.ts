'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { claimGuestInquiry } from '@/lib/guest-inquiry/claim'
import { GUEST_CLAIM_PATH, GUEST_LINK_COOKIE } from '@/lib/guest-inquiry/link'

const SIGN_IN = `/prijava?redirect=${GUEST_CLAIM_PATH}`

export async function claimInquiryAction() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect(SIGN_IN)

  const store = await cookies()
  const inquiryId = await claimGuestInquiry(store.get(GUEST_LINK_COOKIE)?.value, user)
  if (!inquiryId) redirect(GUEST_CLAIM_PATH) // the page explains why

  store.delete({ name: GUEST_LINK_COOKIE, path: GUEST_CLAIM_PATH })
  redirect(`/povprasevanja/${inquiryId}`)
}

export async function switchAccountAction() {
  const supabase = await createClient()
  await supabase.auth.signOut({ scope: 'local' })
  redirect(SIGN_IN)
}
