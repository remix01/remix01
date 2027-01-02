import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/** Temporary, previews only: does Google accept the key Preview shares with Production? One fixed place, no database. */
export async function GET() {
  if (process.env.VERCEL_ENV !== 'preview') return new NextResponse(null, { status: 404 })
  const key = process.env.GOOGLE_MAPS_API_KEY
  if (!key) return NextResponse.json({ configured: false })
  try {
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json')
    url.search = new URLSearchParams({ address: 'Voklo', components: 'country:SI', region: 'si', language: 'sl', key }).toString()
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(3000) })
    const data = await response.json()
    return NextResponse.json({ configured: true, http: response.status, status: data?.status, location: data?.results?.[0]?.geometry?.location })
  } catch (error) {
    return NextResponse.json({ configured: true, error: (error as Error).name })
  }
}
