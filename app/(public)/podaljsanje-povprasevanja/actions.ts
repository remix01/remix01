'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { EXTENSION_COOKIE, EXTENSION_PATH, extendInquiry } from '@/lib/inquiry-expiry'

export async function extendInquiryAction() {
  const extended = await extendInquiry((await cookies()).get(EXTENSION_COOKIE)?.value)
  redirect(extended ? `${EXTENSION_PATH}?podaljsano=1` : EXTENSION_PATH) // the page explains why not
}
