import { NextRequest } from 'next/server'
import { PRIVATE_NO_STORE } from '@/lib/http/cache-headers'

/**
 * Where Stripe sends the customer after the bank's check. Stripe adds the client secret of
 * the payment to the address, so no page may open there: scripts, analytics and the browser
 * history would see it. This only drops the parameters; the page asks the server for the state.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const known = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
  return new Response(null, {
    status: 303,
    headers: {
      Location: known ? `/povprasevanja/${id}/placilo` : '/povprasevanja',
      'Cache-Control': PRIVATE_NO_STORE,
      'Referrer-Policy': 'no-referrer',
    },
  })
}
