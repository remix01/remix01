import { offerStatus } from '@/lib/state/ponudbe-status'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { canonicalWriteGateway } from '@/lib/services/canonicalWriteGateway'

export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await req.json()
    const {
      ponudba_id,
      obrtnik_id,
      rating,
      quality_rating,
      punctuality_rating,
      price_rating,
      comment,
      photos,
    } = body

    // Validacija
    if (typeof ponudba_id !== 'string' || typeof obrtnik_id !== 'string' || !Number.isInteger(rating)) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    if ([rating, quality_rating, punctuality_rating, price_rating].some(n => n != null && (!Number.isInteger(n) || n < 1 || n > 5))) {
      return NextResponse.json({ error: 'Invalid rating' }, { status: 400 })
    }

    // Check if ponudba exists and belongs to this narocnik
    const { data: ponudba, error: ponudbaError } = await supabaseAdmin
      .from('ponudbe')
      .select('id, status, obrtnik_id, povprasevanja(narocnik_id,obrtnik_id,status)')
      .eq('id', ponudba_id)
      .single()

    if (ponudbaError || !ponudba) {
      return NextResponse.json({ error: 'Ponudba not found' }, { status: 404 })
    }

    const inquiry = ponudba.povprasevanja as unknown as { narocnik_id: string; obrtnik_id: string | null; status: string }
    if (inquiry?.narocnik_id !== user.id || ponudba.obrtnik_id !== obrtnik_id ||
        (inquiry.obrtnik_id && inquiry.obrtnik_id !== obrtnik_id)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (inquiry.status !== 'zakljuceno' || offerStatus(ponudba.status) !== 'sprejeta') {
      return NextResponse.json({ error: 'Ocena zahteva zaključeno delo in sprejeto ponudbo.' }, { status: 409 })
    }

    // Check if review already exists
    const { data: existingReview, error: lookupError } = await supabaseAdmin
      .from('ocene')
      .select('id')
      .eq('ponudba_id', ponudba_id)
      .maybeSingle()

    if (lookupError) throw lookupError
    if (existingReview) {
      return NextResponse.json({ error: 'Review already exists' }, { status: 409 })
    }

    // Insert review
    const { data: review, error: insertError } = await supabaseAdmin
      .from('ocene')
      .insert({
        ponudba_id,
        obrtnik_id,
        narocnik_id: user.id,
        rating,
        quality_rating: quality_rating || null,
        punctuality_rating: punctuality_rating || null,
        price_rating: price_rating || null,
        comment: comment || null,
        photos: photos || null,
      })
      .select()
      .single()

    if (insertError?.code === '23505') return NextResponse.json({error:'Ocena že obstaja'}, {status:409})
    if (insertError) {
      console.error('[v0] Insert error:', insertError)
      return NextResponse.json({ error: 'Failed to create review' }, { status: 500 })
    }

    // Create notification for craftsman
    await canonicalWriteGateway.appendNotification({
      user_id: obrtnik_id,
      type: 'nova_ocena',
      title: 'Prejeli ste novo oceno!',
      message: `Naročnik vam je dal oceno ${rating} ⭐`,
      action_url: '/partner-dashboard',
      read: false,
    }, 'api.reviews.create')

    return NextResponse.json({ success: true, ocena_id: review.id })
  } catch (err) {
    console.error('[v0] Error:', err)
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
