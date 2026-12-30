import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { createClient } from '@/lib/supabase/server'
import { generateAndStorePage } from '@/lib/seo/ai-generator'
import { hasAnthropicAI } from '@/lib/env'

async function requireAdmin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data } = await supabaseAdmin
    .from('admin_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('aktiven', true)
    .maybeSingle()
  return data ? user : null
}

export async function POST(req: Request) {
  const admin = await requireAdmin()
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasAnthropicAI()) return NextResponse.json({ error: 'ANTHROPIC_API_KEY not configured' }, { status: 503 })

  const { locale, categorySlug, slCategorySlug, categoryName, citySlug, cityName } = await req.json()

  if (!locale || !categorySlug || !slCategorySlug || !categoryName) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
  }

  let result: Awaited<ReturnType<typeof generateAndStorePage>>
  try {
    result = await generateAndStorePage({
      locale,
      categorySlug,
      slCategorySlug,
      categoryName,
      citySlug,
      cityName,
      adminId: admin.id,
    })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    throw error
  }

  if (!result.success) return NextResponse.json({ error: result.error }, { status: 500 })
  return NextResponse.json({ ok: true })
}
