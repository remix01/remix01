'use server'

import { supabaseAdmin, logAction } from '@/lib/supabase-admin'
import { revalidatePath } from 'next/cache'
import type { Stranka, Partner, AdminStats, ChartData } from '@/types/admin'
import { offerStatus, offerStatuses } from '@/lib/state/ponudbe-status'
import { requireAdmin } from '@/lib/admin-auth'
import { transitionOnboardingState } from '@/lib/onboarding/state-machine'
import { canonicalWriteGateway } from '@/lib/services/canonicalWriteGateway'
import { sendNotification } from '@/lib/notifications'
import { assertPovprasevanjeTransition } from '@/lib/state/povprasevanja-status'

async function ensureAdminAccess() {
  await requireAdmin()
}

export async function getAdminStats(): Promise<AdminStats> {
  await ensureAdminAccess()
  const now = new Date()
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const twoMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1)

  const [
    { count: skupajStranke },
    { count: skupajPartnerji },
    { count: strankeLastMonth },
    { count: strankeMonthBefore },
    { count: partnerjiLastMonth },
    { count: partnerjiMonthBefore },
    { count: cakajoceVerifikacije },
  ] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('*', { count: 'exact', head: true })
      .eq('role', 'narocnik'),
    supabaseAdmin
      .from('obrtnik_profiles')
      .select('*', { count: 'exact', head: true }),
    supabaseAdmin
      .from('profiles')
      .select('*', { count: 'exact', head: true })
      .eq('role', 'narocnik')
      .gte('created_at', lastMonth.toISOString()),
    supabaseAdmin
      .from('profiles')
      .select('*', { count: 'exact', head: true })
      .eq('role', 'narocnik')
      .gte('created_at', twoMonthsAgo.toISOString())
      .lt('created_at', lastMonth.toISOString()),
    supabaseAdmin
      .from('obrtnik_profiles')
      .select('*', { count: 'exact', head: true })
      .gte('created_at', lastMonth.toISOString()),
    supabaseAdmin
      .from('obrtnik_profiles')
      .select('*', { count: 'exact', head: true })
      .gte('created_at', twoMonthsAgo.toISOString())
      .lt('created_at', lastMonth.toISOString()),
    supabaseAdmin
      .from('obrtnik_profiles')
      .select('*', { count: 'exact', head: true })
      .eq('is_verified', false),
  ])

  const rastStrank = (strankeMonthBefore || 0) > 0
    ? Math.round((((strankeLastMonth || 0) - (strankeMonthBefore || 0)) / (strankeMonthBefore || 0)) * 100)
    : 100

  const rastPartnerjev = (partnerjiMonthBefore || 0) > 0
    ? Math.round((((partnerjiLastMonth || 0) - (partnerjiMonthBefore || 0)) / (partnerjiMonthBefore || 0)) * 100)
    : 100

  return {
    skupajStranke: skupajStranke || 0,
    skupajPartnerji: skupajPartnerji || 0,
    cakajoceVerifikacije: cakajoceVerifikacije || 0,
    aktivniUporabniki: (skupajStranke || 0) + (skupajPartnerji || 0),
    rastStrank,
    rastPartnerjev,
  }
}

export async function getStranke(
  filter?: string,
  sortBy: 'createdAt' | 'name' = 'createdAt',
  page = 1,
  pageSize = 10
) {
  await ensureAdminAccess()
  const skip = (page - 1) * pageSize

  let query = supabaseAdmin
    .from('profiles')
    .select('*', { count: 'exact' })
    .eq('role', 'narocnik')

  if (filter) {
    query = query.or(`full_name.ilike.%${filter}%,email.ilike.%${filter}%`)
  }

  const { data: users, count: total } = await query
    .order(sortBy === 'createdAt' ? 'created_at' : 'full_name', { ascending: sortBy !== 'createdAt' })
    .range(skip, skip + pageSize - 1)

  const stranke: Stranka[] = (users || []).map((user: any) => {
    const fullName = user.full_name || `${user.first_name || ''} ${user.last_name || ''}`.trim()
    return {
      id: user.id,
      ime: fullName.split(' ')[0] || user.email?.split('@')[0] || '',
      priimek: fullName.split(' ').slice(1).join(' ') || '',
      email: user.email,
      telefon: user.phone || undefined,
      lokacija: user.location_city || undefined,
      createdAt: new Date(user.created_at),
      status: 'AKTIVEN' as const,
      narocil: 0,
    }
  })

  return { stranke, total: total || 0, pages: Math.ceil((total || 0) / pageSize) }
}

export async function getPartnerji(
  filter?: string,
  statusFilter?: string,
  sortBy: 'createdAt' | 'ocena' = 'createdAt',
  page = 1,
  pageSize = 10
) {
  await ensureAdminAccess()
  const skip = (page - 1) * pageSize

  let query = supabaseAdmin
    .from('obrtnik_profiles')
    .select('*, account:profiles!inner(is_suspended)', { count: 'exact' })

  if (statusFilter) query = query.eq('account.is_suspended', statusFilter === 'SUSPENDIRAN')
  if (statusFilter === 'PENDING') {
    query = query.eq('is_verified', false).eq('verification_status', 'pending')
  } else if (statusFilter === 'AKTIVEN') {
    query = query.eq('is_verified', true).eq('is_available', true)
  } else if (statusFilter === 'NEAKTIVEN') {
    query = query.eq('is_verified', true).eq('is_available', false)
  }

  const { data: obrtniki, count: total, error: queryError } = await query
    .order(sortBy === 'createdAt' ? 'created_at' : 'avg_rating', { ascending: sortBy !== 'createdAt' })
    .range(skip, skip + pageSize - 1)

  if (queryError) throw queryError
  const ids = (obrtniki || []).map((o: any) => o.id)

  // Fetch email/phone from profiles (obrtnik_profiles has no email column)
  let profileMap: Record<string, { email: string; phone: string | null }> = {}
  if (ids.length > 0) {
    const { data: profileData } = await supabaseAdmin
      .from('profiles')
      .select('id, email, phone')
      .in('id', ids)
    profileMap = Object.fromEntries((profileData || []).map((p: any) => [p.id, p]))
  }

  let categoriesByObrtnik: Record<string, string> = {}
  if (ids.length > 0) {
    const { data: categoryLinks } = await supabaseAdmin
      .from('obrtnik_categories')
      .select('obrtnik_id, categories(name)')
      .in('obrtnik_id', ids)

    categoriesByObrtnik = Object.fromEntries(
      (categoryLinks || [])
        .map((row: any) => {
          const categoryName = Array.isArray(row.categories)
            ? row.categories[0]?.name
            : row.categories?.name
          return [row.obrtnik_id, categoryName]
        })
        .filter(([, categoryName]) => Boolean(categoryName))
    )
  }

  let partnerji: Partner[] = (obrtniki || []).map((profile: any) => ({
    id: profile.id,
    ime: profile.business_name || '',
    podjetje: profile.business_name,
    tip: categoriesByObrtnik[profile.id] || '—',
    email: profileMap[profile.id]?.email || '-',
    telefon: profileMap[profile.id]?.phone || undefined,
    subscriptionTier: profile.subscription_tier,
    createdAt: new Date(profile.created_at),
    status: partnerStatus(profile, profile.account?.is_suspended),
    ocena: profile.avg_rating || 0,
    steviloPrevozov: 0,
  }))

  // Apply filter after join (search on business_name or email)
  if (filter) {
    const f = filter.toLowerCase()
    partnerji = partnerji.filter(p =>
      p.ime.toLowerCase().includes(f) || p.email.toLowerCase().includes(f)
    )
  }

  return { partnerji, total: total || 0, pages: Math.ceil((total || 0) / pageSize) }
}

export async function odobriPartnerja(id: string): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = await requireAdmin(['super_admin', 'support'], 'write')

    const { data: current } = await supabaseAdmin
      .from('obrtnik_profiles')
      .select('id, verification_status, is_verified')
      .eq('id', id)
      .maybeSingle()

    if (!current) return { success: false, error: 'Partner ni bil najden.' }

    const updates = {
      is_verified: true,
      verification_status: 'verified',
      verified_at: new Date().toISOString(),
      blocked_reason: null,
    }

    // Use update (not upsert) — row is confirmed to exist; upsert INSERT path
    // would fail with 23502 because business_name has no default.
    await canonicalWriteGateway.updateProviderProfile(id, updates, 'admin.odobriPartnerja')

    await Promise.allSettled([
      supabaseAdmin.from('provider_approval_transitions').insert({
        provider_id: id,
        from_state: current.verification_status,
        to_state: 'verified',
        actor: admin.userId,
        reason: null,
      }),
      supabaseAdmin
        .from('verifications')
        .update({
          status: 'approved',
          reviewed_by: admin.userId,
          reviewed_at: new Date().toISOString(),
          notes: 'Odobril administrator',
        })
        .eq('obrtnik_id', id)
        .eq('status', 'pending'),
      logAction(admin.userId, 'PROVIDER_APPROVED', 'obrtnik_profiles', id, current, updates),
      transitionOnboardingState(id).catch((e) =>
        console.error('[odobriPartnerja] onboarding transition failed:', e)
      ),
      // Only notify if transitioning from a non-verified state (idempotency guard)
      current.verification_status !== 'verified' &&
        sendNotification({
          userId: id,
          type: 'profil_verificiran',
          title: 'Vaš profil je bil verificiran',
          message: 'Čestitamo! Administrator je odobril vaš profil. Zdaj ste vidni naročnikom.',
          link: '/obrtnik/dashboard',
          metadata: { verified_by: admin.userId },
        }).catch((e) => console.error('[odobriPartnerja] notification failed:', e)),
    ])

    revalidatePath('/admin/partnerji')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e.message || 'Napaka pri odobritvi partnerja.' }
  }
}

export async function zavrniPartnerja(id: string, razlog: string): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = await requireAdmin(['super_admin', 'support'], 'write')

    const { data: current } = await supabaseAdmin
      .from('obrtnik_profiles')
      .select('id, verification_status, is_verified')
      .eq('id', id)
      .maybeSingle()

    if (!current) return { success: false, error: 'Partner ni bil najden.' }

    const updates = {
      is_verified: false,
      verification_status: 'rejected',
      blocked_reason: razlog || null,
    }

    await canonicalWriteGateway.updateProviderProfile(id, updates, 'admin.zavrniPartnerja')

    await Promise.allSettled([
      supabaseAdmin.from('provider_approval_transitions').insert({
        provider_id: id,
        from_state: current.verification_status,
        to_state: 'rejected',
        actor: admin.userId,
        reason: razlog,
      }),
      supabaseAdmin
        .from('verifications')
        .update({
          status: 'rejected',
          reviewed_by: admin.userId,
          reviewed_at: new Date().toISOString(),
          notes: razlog,
        })
        .eq('obrtnik_id', id)
        .eq('status', 'pending'),
      logAction(admin.userId, 'PROVIDER_REJECTED', 'obrtnik_profiles', id, current, updates),
      transitionOnboardingState(id).catch((e) =>
        console.error('[zavrniPartnerja] onboarding transition failed:', e)
      ),
    ])

    revalidatePath('/admin/partnerji')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e.message || 'Napaka pri zavrnitvi partnerja.' }
  }
}

function partnerStatus(profile: {is_verified: boolean | null; is_available: boolean | null; verification_status?: string | null}, suspended?: boolean): Partner['status'] {
  if (suspended) return 'SUSPENDIRAN'
  if (!profile.is_verified) return profile.verification_status === 'rejected' ? 'ZAVRNJEN' : 'PENDING'
  return profile.is_available ? 'AKTIVEN' : 'NEAKTIVEN'
}

async function setSuspended(id: string, suspended: boolean, razlog?: string) {
  const admin = await requireAdmin(['super_admin', 'support'], 'status')
  // Legacy providers can have an unset role; the canonical provider row is required.
  const { data: provider, error: providerError } = await supabaseAdmin.from('obrtnik_profiles')
    .select('id').eq('id', id).maybeSingle()
  if (providerError) {
    console.error('[Admin provider] Eligibility query failed', { code: providerError.code })
    throw new Error('Preverjanje obrtnika ni uspelo.')
  }
  if (!provider) throw new Error('Obrtnik ni najden.')
  const { data, error } = await supabaseAdmin.from('profiles').update({ is_suspended: suspended })
    .eq('id', id).or('role.eq.obrtnik,role.is.null').select('id').single()
  if (error || !data) throw error ?? new Error('Obrtnik ni najden.')
  await logAction(admin.userId, suspended ? 'PROVIDER_SUSPENDED' : 'PROVIDER_REACTIVATED', 'profiles', id, undefined, { is_suspended: suspended, razlog })
}

export async function suspendiranjPartnerja(id: string, razlog?: string) {
  await setSuspended(id, true, razlog)
  revalidatePath('/admin/partnerji')
}

export async function getStranka(id: string): Promise<Stranka | null> {
  await ensureAdminAccess()
  const { data: user } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', id)
    .eq('role', 'narocnik')
    .single()

  if (!user) return null

  const fullName = user.full_name || `${user.first_name || ''} ${user.last_name || ''}`.trim()
  return {
    id: user.id,
    ime: fullName.split(' ')[0] || user.email?.split('@')[0] || '',
    priimek: fullName.split(' ').slice(1).join(' ') || '',
    email: user.email ?? '',
    telefon: user.phone || undefined,
    lokacija: user.location_city || undefined,
    createdAt: new Date(user.created_at ?? Date.now()),
    status: user.is_suspended ? ('SUSPENDIRAN' as const) : ('AKTIVEN' as const),
    narocil: 0,
  }
}

export async function getPartner(id: string): Promise<Partner | null> {
  await ensureAdminAccess()
  const [{ data: profile }, { data: profileData }, { data: categoryLink }] = await Promise.all([
    supabaseAdmin.from('obrtnik_profiles').select('*').eq('id', id).single(),
    supabaseAdmin.from('profiles').select('email, phone, is_suspended').eq('id', id).maybeSingle(),
    supabaseAdmin
      .from('obrtnik_categories')
      .select('categories(name)')
      .eq('obrtnik_id', id)
      .limit(1)
      .maybeSingle(),
  ])

  if (!profile) return null
  const linkedCategory: any = categoryLink?.categories
  const partnerTip = Array.isArray(linkedCategory)
    ? linkedCategory[0]?.name
    : linkedCategory?.name

  return {
    id: profile.id,
    ime: profile.business_name || '',
    podjetje: profile.business_name,
    tip: partnerTip || '—',
    email: profileData?.email || '-',
    telefon: profileData?.phone || undefined,
    subscriptionTier: profile.subscription_tier,
    createdAt: new Date(profile.created_at),
    status: partnerStatus(profile, profileData?.is_suspended),
    ocena: profile.avg_rating || 0,
    steviloPrevozov: 0,
  }
}

export async function getAdminPovprasevanja(
  search = '',
  statusFilter = 'vse',
  page = 1,
  pageSize = 20
) {
  await ensureAdminAccess()
  const offset = (page - 1) * pageSize
  let query = supabaseAdmin
    .from('povprasevanja')
    .select('id, title, location_city, status, created_at, category_id, narocnik_id', { count: 'exact' })

  if (statusFilter !== 'vse') {
    query = query.eq('status', statusFilter)
  }

  if (search) {
    query = query.or(`title.ilike.%${search}%,location_city.ilike.%${search}%`)
  }

  const { data: rows, count } = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + pageSize - 1)

  const categoryIds = [...new Set((rows || []).map((r: any) => r.category_id).filter(Boolean))]
  const narocnikIds = [...new Set((rows || []).map((r: any) => r.narocnik_id).filter(Boolean))]

  const [{ data: categories }, { data: narocniki }] = await Promise.all([
    categoryIds.length
      ? supabaseAdmin.from('categories').select('id, name').in('id', categoryIds)
      : Promise.resolve({ data: [] as any[] }),
    narocnikIds.length
      ? supabaseAdmin.from('profiles').select('id, first_name, last_name, full_name, email').in('id', narocnikIds)
      : Promise.resolve({ data: [] as any[] }),
  ])

  const categoryMap = Object.fromEntries((categories || []).map((c: any) => [c.id, c.name]))
  const narocnikMap = Object.fromEntries((narocniki || []).map((n: any) => [n.id, n]))

  const items = (rows || []).map((row: any) => {
    const narocnik = narocnikMap[row.narocnik_id]
    const fullName = narocnik?.full_name || `${narocnik?.first_name || ''} ${narocnik?.last_name || ''}`.trim()
    return {
      id: row.id,
      title: row.title,
      location_city: row.location_city,
      status: row.status,
      created_at: row.created_at,
      category_name: categoryMap[row.category_id] || '—',
      narocnik_name: fullName || '—',
      narocnik_email: narocnik?.email || '—',
    }
  })

  return {
    items,
    total: count || 0,
    pageSize,
  }
}

export async function getAdminOffers(
  search = '',
  statusFilter = 'vse',
  page = 1,
  pageSize = 20
) {
  await ensureAdminAccess()
  const offset = (page - 1) * pageSize

  let query = supabaseAdmin
    .from('ponudbe')
    .select('id, status, created_at, povprasevanje_id, obrtnik_id, price_estimate, message', { count: 'exact' })

  if (statusFilter !== 'vse') {
    query = query.in('status', offerStatuses(statusFilter))
  }

  if (search) {
    query = query.or(`message.ilike.%${search}%`)
  }

  const { data: rows, count } = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + pageSize - 1)

  const povprasevanjeIds = [...new Set((rows || []).map((row: any) => row.povprasevanje_id).filter(Boolean))]
  const obrtnikIds = [...new Set((rows || []).map((row: any) => row.obrtnik_id).filter(Boolean))]

  const [{ data: inquiries }, { data: craftworkers }] = await Promise.all([
    povprasevanjeIds.length
      ? supabaseAdmin
        .from('povprasevanja')
        .select('id, title, location_city')
        .in('id', povprasevanjeIds)
      : Promise.resolve({ data: [] as any[] }),
    obrtnikIds.length
      ? supabaseAdmin
        .from('obrtnik_profiles')
        .select('id, business_name')
        .in('id', obrtnikIds)
      : Promise.resolve({ data: [] as any[] }),
  ])

  const inquiryMap = Object.fromEntries((inquiries || []).map((row: any) => [row.id, row]))
  const craftworkerMap = Object.fromEntries((craftworkers || []).map((row: any) => [row.id, row]))

  const items = (rows || [])
    .map((row: any) => {
      const inquiry = inquiryMap[row.povprasevanje_id]
      const craftworker = craftworkerMap[row.obrtnik_id]
      const amount = row.price_estimate ?? null

      return {
        id: row.id,
        status: offerStatus(row.status || '—'),
        created_at: row.created_at,
        amount,
        message: row.message || '',
        inquiry_id: row.povprasevanje_id,
        inquiry_title: inquiry?.title || '—',
        inquiry_city: inquiry?.location_city || '—',
        partner_id: row.obrtnik_id,
        partner_name: craftworker?.business_name || '—',
      }
    })
    .filter((item) => {
      if (!search) return true
      const q = search.toLowerCase()
      return (
        item.id.toLowerCase().includes(q) ||
        item.inquiry_title.toLowerCase().includes(q) ||
        item.partner_name.toLowerCase().includes(q) ||
        item.message.toLowerCase().includes(q)
      )
    })

  return {
    items,
    total: count || 0,
    pageSize,
  }
}

async function requireCustomer(id: string) {
  const [profile, adminUser] = await Promise.all([
    supabaseAdmin.from('profiles').select('id, is_suspended').eq('id', id).eq('role', 'narocnik').maybeSingle(),
    supabaseAdmin.from('admin_users').select('id').eq('auth_user_id', id).eq('aktiven', true).maybeSingle(),
  ])
  if (profile.error) throw profile.error
  if (adminUser.error) throw adminUser.error
  if (!profile.data) throw new Error('Stranka ne obstaja.')
  if (adminUser.data) throw new Error('Računa administratorja ni mogoče spreminjati kot stranko.')
  return profile.data
}

export async function updateStrankaStatus(id: string, status: 'AKTIVEN' | 'SUSPENDIRAN') {
  await requireAdmin(['super_admin', 'support'], 'write')
  await requireCustomer(id)
  if (status !== 'AKTIVEN' && status !== 'SUSPENDIRAN') throw new Error('Neveljaven status.')
  if (status === 'AKTIVEN') {
    // Lifts the login ban set by deactivateStranka
    const { error } = await supabaseAdmin.auth.admin.updateUserById(id, { ban_duration: 'none' })
    if (error) throw error
  }
  await canonicalWriteGateway.createOrUpdateProfile({ id, is_suspended: status === 'SUSPENDIRAN' }, 'admin.updateStrankaStatus')
  revalidatePath(`/admin/stranke/${id}`)
  revalidatePath('/admin/stranke')
}

/**
 * Blocks the customer's login and keeps all data. A profile cannot be deleted:
 * escrow_audit_log is immutable, so the foreign key cannot clear performed_by.
 * updateStrankaStatus(id, 'AKTIVEN') reverses it.
 */
export async function deactivateStranka(id: string): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = await requireAdmin(['super_admin', 'support'], 'write')

    const profile = await requireCustomer(id)

    const { error: banError } = await supabaseAdmin.auth.admin.updateUserById(id, { ban_duration: '876000h' })
    if (banError) throw banError
    await canonicalWriteGateway.createOrUpdateProfile({ id, is_suspended: true }, 'admin.deactivateStranka')
    await logAction(admin.userId, 'CUSTOMER_DEACTIVATED', 'profiles', id, { is_suspended: profile.is_suspended }, { is_suspended: true })

    revalidatePath(`/admin/stranke/${id}`)
    revalidatePath('/admin/stranke')
    return { success: true }
  } catch (e: any) {
    console.error('[deactivateStranka] failed:', id, e)
    return { success: false, error: e.message || 'Napaka pri deaktivaciji stranke' }
  }
}

export async function updateStranka(
  id: string,
  data: { ime?: string; priimek?: string; telefon?: string; lokacija?: string }
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin(['super_admin', 'support'], 'write')
  await requireCustomer(id)
  const updates: Record<string, string | null> = {}
  if (data.ime !== undefined || data.priimek !== undefined) {
    const { data: existing } = await supabaseAdmin.from('profiles').select('full_name').eq('id', id).single()
    const parts = (existing?.full_name || '').split(' ')
    const newIme = data.ime ?? parts[0] ?? ''
    const newPriimek = data.priimek ?? parts.slice(1).join(' ') ?? ''
    updates.full_name = `${newIme} ${newPriimek}`.trim()
  }
  if (data.telefon !== undefined) updates.phone = data.telefon || null
  if (data.lokacija !== undefined) updates.location_city = data.lokacija || null

  try {
    await canonicalWriteGateway.createOrUpdateProfile({ id, ...updates }, 'admin.updateStranka')
  } catch (e: any) {
    return { success: false, error: e.message }
  }
  revalidatePath(`/admin/stranke/${id}`)
  return { success: true }
}

export async function deletePartner(id: string) {
  await requireAdmin(['super_admin'])
  await canonicalWriteGateway.deleteProviderProfile(id, 'admin.deletePartner')
  revalidatePath('/admin/partnerji')
}

export async function updatePartner(
  id: string,
  data: { business_name?: string; telefon?: string; lokacija?: string; subscription_tier?: string }
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin(['super_admin', 'support'], 'write')
  const obrtnikUpdates: Record<string, string | null> = {}
  if (data.business_name !== undefined) obrtnikUpdates.business_name = data.business_name || null
  if (data.subscription_tier !== undefined) obrtnikUpdates.subscription_tier = data.subscription_tier || null

  const profileUpdates: Record<string, string | null> = {}
  if (data.telefon !== undefined) profileUpdates.phone = data.telefon || null
  if (data.lokacija !== undefined) profileUpdates.location_city = data.lokacija || null

  try {
    if (Object.keys(obrtnikUpdates).length) {
      await canonicalWriteGateway.createOrUpdateProviderProfile({ id, ...obrtnikUpdates }, 'admin.updatePartner')
    }
    if (Object.keys(profileUpdates).length) {
      await canonicalWriteGateway.createOrUpdateProfile({ id, ...profileUpdates }, 'admin.updatePartner')
    }
  } catch (e: any) {
    return { success: false, error: e.message }
  }
  revalidatePath(`/admin/partnerji/${id}`)
  return { success: true }
}

export async function getAdminPovprasevanjeDetail(id: string) {
  await ensureAdminAccess()
  const { data: row, error } = await supabaseAdmin
    .from('povprasevanja')
    .select('id, title, description, status, location_city, narocnik_id, category_id, urgency, budget_min, budget_max, preferred_date_from, preferred_date_to, assigned_to, admin_opomba')
    .eq('id', id)
    .maybeSingle()
  if (error) {
    console.error('[admin] Inquiry lookup failed', error.code)
    throw new Error('Povpraševanja ni bilo mogoče naložiti.')
  }
  if (!row) return null

  const narocnik = row.narocnik_id
    ? (await supabaseAdmin.from('profiles').select('full_name, email, phone').eq('id', row.narocnik_id).single()).data
    : null

  const category = row.category_id
    ? (await supabaseAdmin.from('categories').select('name').eq('id', row.category_id).single()).data
    : null

  const { data: obrtniki } = await supabaseAdmin
    .from('obrtnik_profiles')
    .select('id, business_name')
    .eq('is_verified', true)
    .order('business_name')

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    location_city: row.location_city,
    category_id: row.category_id,
    category_name: category?.name ?? '—',
    urgency: row.urgency,
    budget_min: row.budget_min,
    budget_max: row.budget_max,
    preferred_date_from: row.preferred_date_from,
    preferred_date_to: row.preferred_date_to,
    assigned_to: row.assigned_to,
    admin_opomba: row.admin_opomba ?? '',
    narocnik_id: row.narocnik_id,
    narocnik_ime: narocnik?.full_name ?? '—',
    narocnik_email: narocnik?.email ?? '—',
    narocnik_telefon: narocnik?.phone ?? '',
    obrtniki: obrtniki ?? [],
  }
}

export async function updatePovprasevanjeAdmin(
  id: string,
  data: {
    status?: string
    assigned_to?: string | null
    urgency?: string
    budget_min?: number | null
    budget_max?: number | null
    preferred_date_from?: string | null
    preferred_date_to?: string | null
    admin_opomba?: string
  }
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin(['super_admin', 'support'], 'write')
  const updates: Record<string, any> = {}
  if (data.status !== undefined) {
    const { data: current } = await supabaseAdmin
      .from('povprasevanja')
      .select('status')
      .eq('id', id)
      .maybeSingle()
    if (!current) return { success: false, error: 'Povpraševanje ni bilo najdeno.' }
    try {
      assertPovprasevanjeTransition(current.status, data.status)
    } catch {
      return { success: false, error: 'Neveljaven prehod statusa.' }
    }
    updates.status = data.status
  }
  if (data.assigned_to !== undefined) updates.assigned_to = data.assigned_to || null
  if (data.urgency !== undefined) updates.urgency = data.urgency
  if (data.budget_min !== undefined) updates.budget_min = data.budget_min
  if (data.budget_max !== undefined) updates.budget_max = data.budget_max
  if (data.preferred_date_from !== undefined) updates.preferred_date_from = data.preferred_date_from || null
  if (data.preferred_date_to !== undefined) updates.preferred_date_to = data.preferred_date_to || null
  if (data.admin_opomba !== undefined) updates.admin_opomba = data.admin_opomba

  try {
    await canonicalWriteGateway.createOrUpdatePovprasevanje(id, updates, 'admin.updatePovprasevanje')
  } catch (e: any) {
    return { success: false, error: e.message }
  }
  revalidatePath(`/admin/povprasevanja/${id}`)
  revalidatePath('/admin/povprasevanja')
  return { success: true }
}

export async function reaktivirajPartnerja(id: string): Promise<{ success: boolean; error?: string }> {
  try {
    await setSuspended(id, false)
    revalidatePath(`/admin/partnerji/${id}`)
    revalidatePath('/admin/partnerji')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e.message || 'Napaka pri reaktivaciji partnerja.' }
  }
}

export async function bulkSuspendStranke(ids: string[]): Promise<void> {
  await requireAdmin(['super_admin', 'support'], 'write')
  await Promise.all(ids.map(requireCustomer))
  await Promise.all(ids.map(id => canonicalWriteGateway.createOrUpdateProfile({ id, is_suspended: true }, 'admin.bulkSuspendStranke')))
  revalidatePath('/admin/stranke')
}

export async function bulkDeactivateStranke(ids: string[]): Promise<{ success: boolean; error?: string }> {
  await requireAdmin(['super_admin', 'support'], 'write')
  const results = await Promise.all(ids.map(deactivateStranka))
  const failed = results.filter(r => !r.success)
  return failed.length
    ? { success: false, error: `Neuspešnih deaktivacij: ${failed.length} od ${ids.length}. ${failed[0].error}` }
    : { success: true }
}

export async function exportStrankeCSV(): Promise<string> {
  await ensureAdminAccess()
  const { data: users } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('role', 'narocnik')
    .order('created_at', { ascending: false })

  const header = 'ID,Ime,Priimek,Email,Telefon,Status,Datum registracije\n'
  const rows = (users || []).map((user: any) => {
    const [ime, ...priimekParts] = (user.full_name || '').split(' ')
    const priimek = priimekParts.join(' ')
    return `"${user.id}","${ime}","${priimek}","${user.email}","${user.phone || ''}","AKTIVEN","${new Date(user.created_at).toISOString().split('T')[0]}"`
  }).join('\n')

  return header + rows
}

export async function dodajStranko(data: {
  email: string
  ime: string
  priimek: string
  telefon?: string
  lokacija?: string
}): Promise<{ success: boolean; error?: string }> {
  try {
    await requireAdmin(['super_admin', 'support'], 'write')
    const email = data.email.trim().toLowerCase()
    const ime = data.ime.trim()
    const priimek = data.priimek.trim()
    const fullName = `${ime} ${priimek}`.trim()

    if (!email || !ime) {
      return { success: false, error: 'Ime in e-mail sta obvezna.' }
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { first_name: ime, last_name: priimek },
    })
    if (authError) return { success: false, error: authError.message }

    await canonicalWriteGateway.createOrUpdateProfile({
      id: authData.user.id,
      email,
      full_name: fullName,
      phone: data.telefon || null,
      location_city: data.lokacija?.trim() || null,
      role: 'narocnik',
    }, 'admin.dodajStranko')

    revalidatePath('/admin/stranke')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e.message || 'Napaka pri dodajanju stranke' }
  }
}

export async function getAdminInquiryFormOptions() {
  await ensureAdminAccess()
  const [{ data: categories }, { data: customers }] = await Promise.all([
    supabaseAdmin
      .from('categories')
      .select('id, name')
      .eq('is_active', true)
      .order('sort_order', { ascending: true }),
    supabaseAdmin
      .from('profiles')
      .select('id, full_name, email')
      .eq('role', 'narocnik')
      .order('created_at', { ascending: false }),
  ])

  return {
    categories: categories || [],
    customers: customers || [],
  }
}

export async function dodajPovprasevanjeAdmin(data: {
  narocnik_id: string
  category_id: string
  title: string
  description: string
  location_city: string
  location_region?: string
  urgency?: 'normalno' | 'kmalu' | 'nujno'
  budget_min?: number
  budget_max?: number
  preferred_date_from?: string
  preferred_date_to?: string
}) {
  await requireAdmin(['super_admin', 'support'], 'write')
  try {
    const title = data.title.trim()
    const description = data.description.trim()
    const locationCity = data.location_city.trim()

    if (!data.narocnik_id || !data.category_id || !title || !description || !locationCity) {
      return { success: false, error: 'Izpolnite vsa obvezna polja.' }
    }

    if (data.budget_min && data.budget_max && data.budget_min > data.budget_max) {
      return { success: false, error: 'Minimalni budget ne sme biti večji od maksimalnega.' }
    }

    const { error } = await supabaseAdmin
      .from('povprasevanja')
      .insert({
        narocnik_id: data.narocnik_id,
        category_id: data.category_id,
        title,
        description,
        location_city: locationCity,
        location_region: data.location_region?.trim() || null,
        urgency: data.urgency || 'normalno',
        budget_min: data.budget_min || null,
        budget_max: data.budget_max || null,
        preferred_date_from: data.preferred_date_from || null,
        preferred_date_to: data.preferred_date_to || null,
        status: 'odprto',
      })

    if (error) return { success: false, error: error.message }

    revalidatePath('/admin/povprasevanja')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e.message || 'Napaka pri dodajanju povpraševanja' }
  }
}

export async function dodajPartnerja(data: {
  email: string
  business_name: string
  ime?: string
  priimek?: string
  telefon?: string
  lokacija?: string
  category_id?: string
  verifyNow?: boolean
  subscription_tier?: 'start' | 'pro' | 'elite'
  payment_confirmed?: boolean
}): Promise<{ success: boolean; error?: string }> {
  try {
    await requireAdmin(['super_admin', 'support'], 'write')
    const businessName = data.business_name.trim()
    const email = data.email.trim().toLowerCase()
    const fullName = [data.ime?.trim(), data.priimek?.trim()].filter(Boolean).join(' ').trim()
    const shouldVerify = Boolean(data.verifyNow)
    const subscriptionTier = data.subscription_tier || 'start'
    const paymentConfirmed = Boolean(data.payment_confirmed)

    if (!businessName || businessName.trim().length === 0) {
      return { success: false, error: 'Ime podjetja je obvezno.' }
    }

    if (!email) {
      return { success: false, error: 'E-mail je obvezen.' }
    }

    if (subscriptionTier !== 'start' && !paymentConfirmed) {
      return { success: false, error: 'PRO/ELITE paket lahko dodelite samo po potrjenem plačilu.' }
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { business_name: data.business_name },
    })
    if (authError) return { success: false, error: authError.message }

    await canonicalWriteGateway.createOrUpdateProfile({
      id: authData.user.id,
      email,
      full_name: fullName || businessName,
      phone: data.telefon || null,
      role: 'obrtnik',
      location_city: data.lokacija?.trim() || null,
    }, 'admin.dodajPartnerja')

    await canonicalWriteGateway.createOrUpdateProviderProfile({
      id: authData.user.id,
      business_name: businessName,
      is_verified: shouldVerify,
      verification_status: shouldVerify ? 'verified' : 'pending',
      is_available: shouldVerify,
      subscription_tier: subscriptionTier,
      avg_rating: 0,
      total_reviews: 0,
    }, 'admin.dodajPartnerja')

    if (data.category_id) {
      const { error: categoryError } = await supabaseAdmin
        .from('obrtnik_categories')
        .upsert({
          obrtnik_id: authData.user.id,
          category_id: data.category_id,
        })

      if (categoryError) return { success: false, error: categoryError.message }
    }

    revalidatePath('/admin/partnerji')
    revalidatePath('/mojstri')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e.message || 'Napaka pri dodajanju partnerja' }
  }
}

// ─── Role / Data-Quality Actions ────────────────────────────────────────────

export async function getProblematicniUporabniki() {
  await ensureAdminAccess()

  const [nullRoleRes, allObrtnikiRes, existingProfilesRes, adminUsersRes] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('id, email, full_name, created_at')
      .is('role', null)
      .order('created_at', { ascending: false }),
    supabaseAdmin
      .from('profiles')
      .select('id, email, full_name, created_at')
      .eq('role', 'obrtnik')
      .order('created_at', { ascending: false }),
    supabaseAdmin.from('obrtnik_profiles').select('id'),
    supabaseAdmin.from('admin_users').select('auth_user_id'),
  ])

  const existingObrtnikIds = new Set((existingProfilesRes.data || []).map((p: any) => p.id))
  // Exclude users already registered as admins — their NULL role is intentional
  const adminIds = new Set((adminUsersRes.data || []).map((a: any) => a.auth_user_id))

  const obrtnikiBrezProfila = (allObrtnikiRes.data || []).filter(
    (o: any) => !existingObrtnikIds.has(o.id)
  )

  return {
    nullRoleUsers: (nullRoleRes.data || []).filter((u: any) => !adminIds.has(u.id)) as {
      id: string; email: string; full_name: string | null; created_at: string
    }[],
    obrtnikiBrezProfila: obrtnikiBrezProfila as {
      id: string; email: string; full_name: string | null; created_at: string
    }[],
  }
}

export async function addAsZaposleni(
  id: string,
  vloga: 'SUPER_ADMIN' | 'MODERATOR' | 'OPERATER'
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin(['super_admin'])
  if (!['SUPER_ADMIN', 'MODERATOR', 'OPERATER'].includes(vloga)) throw new Error('Neveljavna vloga.')

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('full_name, email')
    .eq('id', id)
    .single()

  if (!profile || !profile.email) return { success: false, error: 'Profil ne obstaja ali nima e-poštnega naslova' }

  const nameParts = (profile.full_name || '').trim().split(' ')
  const ime = nameParts[0] || profile.email.split('@')[0] || 'Zaposleni'
  const priimek = nameParts.slice(1).join(' ') || '—'

  const { error } = await supabaseAdmin.from('admin_users').insert({
    auth_user_id: id,
    email: profile.email,
    ime,
    priimek,
    vloga,
    aktiven: true,
  })

  if (error) return { success: false, error: error.message }

  revalidatePath('/admin/data-quality')
  revalidatePath('/admin/zaposleni')
  return { success: true }
}

export async function setUserRole(
  id: string,
  role: 'narocnik' | 'obrtnik'
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin(['super_admin', 'support'], 'write')
  if (role !== 'narocnik' && role !== 'obrtnik') throw new Error('Neveljavna vloga.')

  const { data: existing } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('id', id)
    .maybeSingle()

  try {
    if (existing) {
      await canonicalWriteGateway.createOrUpdateProfile({ id, role }, 'admin.setUserRole')
    } else {
      // No profiles row — happens for Google/OAuth users who bypassed /api/registracija.
      // Fetch identity data from auth.users and create the row now.
      const { data: authData } = await supabaseAdmin.auth.admin.getUserById(id)
      const u = authData?.user
      await canonicalWriteGateway.createOrUpdateProfile({
        id,
        role,
        email: u?.email ?? null,
        full_name: u?.user_metadata?.full_name ?? u?.user_metadata?.name ?? null,
      }, 'admin.setUserRole')
    }

    if (role === 'obrtnik') {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('full_name, email')
        .eq('id', id)
        .single()
      const businessName =
        profile?.full_name || (profile?.email?.split('@')[0] ?? 'Obrtnik')
      await canonicalWriteGateway.createOrUpdateProviderProfile({
        id,
        business_name: businessName,
        is_verified: false,
        verification_status: 'pending',
        is_available: false,
      }, 'admin.setUserRole')
    }
  } catch (e: any) {
    return { success: false, error: e.message }
  }

  revalidatePath('/admin/data-quality')
  revalidatePath('/admin/partnerji')
  revalidatePath('/admin/stranke')
  return { success: true }
}

export async function createObrtnikProfile(
  id: string
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin(['super_admin', 'support'], 'write')

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('full_name, email')
    .eq('id', id)
    .single()

  if (!profile) return { success: false, error: 'Profil ne obstaja' }

  const businessName = profile.full_name || (profile.email?.split('@')[0] ?? 'Obrtnik')
  try {
    await canonicalWriteGateway.createOrUpdateProviderProfile({
      id,
      business_name: businessName,
      is_verified: false,
      verification_status: 'pending',
      is_available: false,
    }, 'admin.createObrtnikProfile')
  } catch (e: any) {
    return { success: false, error: e.message }
  }

  revalidatePath('/admin/data-quality')
  revalidatePath('/admin/partnerji')
  return { success: true }
}

// ─── Offer / Ponudba admin actions ──────────────────────────────────────────

/**
 * Admin moderates a ponudba status (e.g. suspend fraudulent offer).
 * Goes through canonicalWriteGateway so writes are logged.
 */
export async function adminUpdatePonudbaStatus(
  ponudbaId: string,
  status: 'poslana' | 'sprejeta' | 'zavrnjena',
  reason?: string
): Promise<{ success: boolean; error?: string }> {
  const admin = await requireAdmin(['super_admin', 'support'], 'write')
  try {
    const payload: Record<string, any> = { id: ponudbaId, status }
    if (reason) payload.admin_opomba = reason

    await canonicalWriteGateway.createOrUpdatePonudba(payload, 'admin.adminUpdatePonudbaStatus')

    await logAction(admin.userId, 'OFFER_STATUS_CHANGED', 'ponudbe', ponudbaId, { status }, payload)

    revalidatePath('/admin/offers')
    revalidatePath('/admin/povprasevanja')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e.message }
  }
}

// ────────────────────────────────────────────────────────────────────────────

export async function getAktivneKategorije() {
  await ensureAdminAccess()
  const { data, error } = await supabaseAdmin
    .from('categories')
    .select('id, name')
    .eq('is_active', true)
    .order('sort_order', { ascending: true })

  if (error) return []
  return data || []
}

export async function getChartData(): Promise<{ stranke: ChartData[]; partnerji: ChartData[] }> {
  await ensureAdminAccess()
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun', 'Jul', 'Avg', 'Sep', 'Okt', 'Nov', 'Dec']
  const now = new Date()
  const chartData: { stranke: ChartData[]; partnerji: ChartData[] } = {
    stranke: [],
    partnerji: [],
  }

  for (let i = 5; i >= 0; i--) {
    const monthDate = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const nextMonthDate = new Date(now.getFullYear(), now.getMonth() - i + 1, 1)

    const [strankeData, partnerjiData] = await Promise.all([
      supabaseAdmin
        .from('profiles')
        .select('*', { count: 'exact', head: true })
        .eq('role', 'narocnik')
        .gte('created_at', monthDate.toISOString())
        .lt('created_at', nextMonthDate.toISOString()),
      supabaseAdmin
        .from('obrtnik_profiles')
        .select('*', { count: 'exact', head: true })
        .gte('created_at', monthDate.toISOString())
        .lt('created_at', nextMonthDate.toISOString()),
    ])

    chartData.stranke.push({
      mesec: months[monthDate.getMonth()],
      vrednost: strankeData.count || 0,
    })

    chartData.partnerji.push({
      mesec: months[monthDate.getMonth()],
      vrednost: partnerjiData.count || 0,
    })
  }

  return chartData
}

export async function getStrankaActivity(userId: string) {
  await ensureAdminAccess()

  // Fetch povprasevanja first; use their IDs to filter escrow (no narocnik_id on escrow_transactions)
  const inquiriesRes = await supabaseAdmin
    .from('povprasevanja')
    .select('id, title, status, created_at')
    .eq('narocnik_id', userId)
    .order('created_at', { ascending: false })
    .limit(20)

  const inquiryIds = (inquiriesRes.data || []).map((r) => r.id)

  const [offersRes, escrowRes] = await Promise.all([
    supabaseAdmin
      .from('ponudbe')
      .select('id, povprasevanje_id, status, price_estimate, created_at')
      .eq('narocnik_id', userId)
      .order('created_at', { ascending: false })
      .limit(20),
    inquiryIds.length
      ? supabaseAdmin
          .from('escrow_transactions')
          .select('id, amount_total_cents, status, created_at')
          .in('inquiry_id', inquiryIds)
          .order('created_at', { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [] as { id: string; amount_total_cents: number; status: string; created_at: string }[] }),
  ])

  return {
    inquiries: inquiriesRes.data || [],
    offers: offersRes.data || [],
    payments: escrowRes.data || [],
  }
}
