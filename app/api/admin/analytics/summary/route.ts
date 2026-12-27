import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { requireAdmin, toAdminAuthFailure } from '@/lib/admin-auth'
import { parseDashboardFilters } from '@/lib/dashboard/filters'
import { toLegacyInquiryStatus } from '@/lib/lead-status'

type EventName = 'inquiry_submitted' | 'offer_sent' | 'offer_accepted' | 'payment_completed'

function getDateWindow() {
  const now = new Date()
  const todayStart = new Date(now)
  todayStart.setHours(0, 0, 0, 0)

  const tomorrowStart = new Date(todayStart)
  tomorrowStart.setDate(tomorrowStart.getDate() + 1)

  const sevenDaysAgo = new Date(todayStart)
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6)

  return { todayStart, tomorrowStart, sevenDaysAgo }
}

async function countAnalyticsEvent(eventName: EventName, fromIso: string, toIso?: string) {
  let query = supabaseAdmin
    .from('analytics_events')
    .select('*', { count: 'exact', head: true })
    .eq('event', eventName)
    .gte('created_at', fromIso)

  if (toIso) {
    query = query.lt('created_at', toIso)
  }

  const { count, error } = await query
  if (error) {
    return { count: null as number | null, error }
  }

  return { count: count ?? 0, error: null }
}

async function countFallback(eventName: EventName, fromIso: string, toIso?: string) {
  if (eventName === 'inquiry_submitted') {
    let query = supabaseAdmin
      .from('povprasevanja')
      .select('*', { count: 'exact', head: true })
      .gte('created_at', fromIso)

    if (toIso) query = query.lt('created_at', toIso)

    const { count, error } = await query
    if (error) throw error

    return count ?? 0
  }

  if (eventName === 'offer_sent') {
    let query = supabaseAdmin
      .from('ponudbe')
      .select('*', { count: 'exact', head: true })
      .gte('created_at', fromIso)

    if (toIso) query = query.lt('created_at', toIso)

    const { count, error } = await query
    if (error) throw error

    return count ?? 0
  }

  if (eventName === 'offer_accepted') {
    let query = supabaseAdmin
      .from('ponudbe')
      .select('*', { count: 'exact', head: true })
      .in('status', ['sprejeta','accepted'])
      .gte('created_at', fromIso)

    if (toIso) query = query.lt('created_at', toIso)

    const { count, error } = await query
    if (error) throw error

    return count ?? 0
  }

  let query = supabaseAdmin
    .from('escrow_transactions')
    .select('*', { count: 'exact', head: true })
    .in('status', ['paid','released','refunded','disputed']).not('stripe_charge_id','is',null).not('stripe_payment_intent_id','is',null)
    .gte('paid_at', fromIso)

  if (toIso) query = query.lt('paid_at', toIso)

  const { count, error } = await query
  if (error) throw error

  return count ?? 0
}

async function getCountWithFallback(
  eventName: EventName,
  fromIso: string,
  toIso: string | undefined,
  useAnalyticsEvents: boolean,
) {
  // Business counts come from canonical records; events measure activity only.

  const fallbackCount = await countFallback(eventName, fromIso, toIso)
  return { count: fallbackCount, source: 'fallback_tables' as const }
}

export async function GET(request: NextRequest) {
  try {
    await requireAdmin()
    const filters = parseDashboardFilters(request.nextUrl.searchParams)
    const legacyInquiryStatus = filters.status ? toLegacyInquiryStatus(filters.status) : undefined
    const applyInquiryFilters = <T>(query: T): T => {
      let q: any = query
      if (legacyInquiryStatus) q = q.eq('status', legacyInquiryStatus)
      if (filters.category) q = q.ilike('kategorija', `%${filters.category}%`)
      if (filters.location) q = q.ilike('location_city', `%${filters.location}%`)
      return q as T
    }

    const { todayStart, tomorrowStart, sevenDaysAgo } = getDateWindow()

    // Decide once: use analytics_events only if it has data in the 7-day window.
    // All metrics in this response use the same source so numbers are comparable.
    let analyticsCheckQuery = supabaseAdmin
      .from('analytics_events')
      .select('*', { count: 'exact', head: true })
      .gte('created_at', sevenDaysAgo.toISOString())
    if (filters.dateRange !== 'custom') {
      const days = filters.dateRange === '30d' ? 30 : filters.dateRange === '90d' ? 90 : 7
      const from = new Date()
      from.setDate(from.getDate() - (days - 1))
      analyticsCheckQuery = analyticsCheckQuery.gte('created_at', from.toISOString())
    }
    const { count: analyticsCount, error: analyticsCheckError } = await analyticsCheckQuery
    const useAnalyticsEvents = !analyticsCheckError && (analyticsCount ?? 0) > 0

    const todayInquiries = await getCountWithFallback(
      'inquiry_submitted',
      todayStart.toISOString(),
      tomorrowStart.toISOString(),
      useAnalyticsEvents,
    )

    const todayConversions = await getCountWithFallback(
      'payment_completed',
      todayStart.toISOString(),
      tomorrowStart.toISOString(),
      useAnalyticsEvents,
    )

    const funnelInquiries = await getCountWithFallback('inquiry_submitted', sevenDaysAgo.toISOString(), undefined, useAnalyticsEvents)
    const funnelOffers = await getCountWithFallback('offer_sent', sevenDaysAgo.toISOString(), undefined, useAnalyticsEvents)
    const funnelAccepted = await getCountWithFallback('offer_accepted', sevenDaysAgo.toISOString(), undefined, useAnalyticsEvents)
    const funnelPaid = await getCountWithFallback('payment_completed', sevenDaysAgo.toISOString(), undefined, useAnalyticsEvents)

    let todayEventsCount: number
    if (useAnalyticsEvents) {
      const { count: rawTodayEvents, error: todayEventsError } = await supabaseAdmin
        .from('analytics_events')
        .select('*', { count: 'exact', head: true })
        .gte('created_at', todayStart.toISOString())
        .lt('created_at', tomorrowStart.toISOString())
      todayEventsCount = todayEventsError ? todayInquiries.count + todayConversions.count : (rawTodayEvents ?? 0)
    } else {
      todayEventsCount = todayInquiries.count + todayConversions.count
    }

    const activeUsersPromise = supabaseAdmin
      .from('analytics_events')
      .select('partner_id')
      .gte('created_at', todayStart.toISOString())
      .lt('created_at', tomorrowStart.toISOString())
      .not('partner_id', 'is', null)

    const trendPromise = supabaseAdmin
      .from('analytics_events')
      .select('created_at, event')
      .gte('created_at', sevenDaysAgo.toISOString())
      .order('created_at', { ascending: true })

    const categoriesPromise = supabaseAdmin
      .from('analytics_events')
      .select('category_id')
      .eq('event', 'inquiry_submitted')
      .gte('created_at', sevenDaysAgo.toISOString())
      .not('category_id', 'is', null)

    const [activeUsersRes, trendRes, categoriesRes] = await Promise.all([
      activeUsersPromise,
      trendPromise,
      categoriesPromise,
    ])

    const uniqueActiveUsers = new Set(activeUsersRes.data?.map((e) => e.partner_id).filter(Boolean) || []).size

    const dailyStats: Record<string, { events: number; inquiries: number; conversions: number }> = {}

    for (let i = 0; i < 7; i++) {
      const date = new Date(sevenDaysAgo)
      date.setDate(date.getDate() + i)
      const key = date.toISOString().split('T')[0]
      dailyStats[key] = { events: 0, inquiries: 0, conversions: 0 }
    }

    if (useAnalyticsEvents && !trendRes.error && trendRes.data) {
      trendRes.data.forEach((event) => {
        if (!event.created_at) return
        const key = event.created_at.split('T')[0]
        if (!dailyStats[key]) return

        dailyStats[key].events += 1
        if (event.event === 'inquiry_submitted') dailyStats[key].inquiries += 1

      })
    } else {
      // Build synthetic trend from core tables (fallback source)
      const {data:inquiries,error:inquiryError} = await applyInquiryFilters(supabaseAdmin
        .from('povprasevanja')
        .select('created_at'))
        .gte('created_at', sevenDaysAgo.toISOString())

      const {data:payments,error:paymentError} = await supabaseAdmin
        .from('escrow_transactions')
        .select('created_at:paid_at')
        .in('status', ['paid','released','refunded','disputed']).not('stripe_charge_id','is',null).not('stripe_payment_intent_id','is',null)
        .gte('paid_at', sevenDaysAgo.toISOString())

      if(inquiryError)throw inquiryError
      inquiries?.forEach((row) => {
        if(!row.created_at)throw new Error('Missing transaction timestamp')
        const key = row.created_at.split('T')[0]
        if (!dailyStats[key]) return
        dailyStats[key].inquiries += 1
        dailyStats[key].events += 1
      })

      if(paymentError)throw paymentError
      payments?.forEach((row) => {
        if(!row.created_at)throw new Error('Missing transaction timestamp')
        const key = row.created_at.split('T')[0]
        if (!dailyStats[key]) return
        dailyStats[key].conversions += 1
        dailyStats[key].events += 1
      })
    }

    if (useAnalyticsEvents && !trendRes.error && trendRes.data) {
      const { data: paid, error: paidError } = await supabaseAdmin
        .from('escrow_transactions')
        .select('paid_at')
        .in('status', ['paid','released','refunded','disputed'])
        .not('stripe_charge_id', 'is', null)
        .not('stripe_payment_intent_id', 'is', null)
        .gte('paid_at', sevenDaysAgo.toISOString())
      if (paidError) throw paidError
      for (const row of paid ?? []) {
        const key = row.paid_at?.split('T')[0]
        if (key && dailyStats[key]) dailyStats[key].conversions++
      }
    }

    const last7Days = Object.entries(dailyStats).map(([date, stats]) => ({ date, ...stats }))

    const categoryCount: Record<string, number> = {}

    if (useAnalyticsEvents && !categoriesRes.error && categoriesRes.data && categoriesRes.data.length > 0) {
      categoriesRes.data.forEach((event) => {
        const category = event.category_id
        if (category) categoryCount[category] = (categoryCount[category] || 0) + 1
      })
    } else {
      const {data:inquiries,error:inquiryError} = await applyInquiryFilters(supabaseAdmin
        .from('povprasevanja')
        .select('kategorija'))
        .gte('created_at', sevenDaysAgo.toISOString())

      if(inquiryError)throw inquiryError
      inquiries?.forEach((row) => {
        const category = row.kategorija || 'Brez kategorije'
        categoryCount[category] = (categoryCount[category] || 0) + 1
      })
    }

    const topCategories = Object.entries(categoryCount)
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)

    return NextResponse.json({
      ok: true,
      today: {
        events: todayEventsCount,
        activeUsers: uniqueActiveUsers,
        inquiries: todayInquiries.count,
        conversions: todayConversions.count,
      },
      last7Days,
      topCategories,
      funnel: {
        inquiries: funnelInquiries.count,
        offers: funnelOffers.count,
        accepted: funnelAccepted.count,
        paid: funnelPaid.count,
      },
      dataSources: {
        primary: useAnalyticsEvents ? 'analytics_events' : 'fallback_tables',
        business:'canonical_tables',
      },
    })
  } catch (error) {
    console.error('[admin/analytics/summary] Fatal error:', error)
    const authFailure = toAdminAuthFailure(error)
    if (authFailure.code === 'UNAUTHORIZED' || authFailure.code === 'FORBIDDEN') {
      return NextResponse.json(
        {
          ok: false,
          error: authFailure.message,
          canonical_error: {
            code: authFailure.code,
            message: authFailure.message,
          },
        },
        { status: authFailure.status }
      )
    }

    return NextResponse.json(
      {
        ok: false,
        error: 'Napaka pri pridobivanju podatkov',
        canonical_error: {
          code: 'INTERNAL_ERROR',
          message: 'Napaka pri pridobivanju podatkov',
        },
      },
      { status: 500 }
    )
  }
}
