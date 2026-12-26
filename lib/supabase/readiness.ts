import { getReadinessReport } from '@/lib/env'

/** Connectivity/permission probe only, without selecting customer row data. */
export async function checkDatabaseReadiness(): Promise<boolean> {
  const missing = getReadinessReport().readiness.required.find(item => item.feature === 'supabase')?.missing
  if (!missing || missing.length) return false
  try {
    const { supabaseAdmin } = await import('@/lib/supabase-admin')
    const result = await supabaseAdmin.from('profiles').select('id', {head:true}).limit(0)
      .abortSignal(AbortSignal.timeout(1500))
    return !result.error
  } catch { return false }
}
