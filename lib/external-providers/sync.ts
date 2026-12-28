import 'server-only'
import { locateCity } from '@/lib/geo/slovenia'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/types/supabase'
import { isLegalEntity, registrationNumber } from './normalize'
import { categoriesForSkd, skdCode } from './skd'

const MAX_RUNS_PER_DAY = 3
const STALE_RUN_MS = 60 * 60 * 1000
const BATCH = 500
/** A file with fewer than half of the entries we show is treated as broken, not as mass closures. */
const MIN_SHARE_OF_KNOWN = 0.5

/** One entry as the source publishes it. Only these fields may be taken over. */
export interface RegistryRecord {
  registrationNumber: string
  businessName: string
  legalForm: string
  skdCode: string
  city: string
  postalCode?: string | null
  active: boolean
}

export interface RegistrySource {
  id: string
  url: string
  /** Sortable identifier of the latest edition, for example its date. Must be cheap. */
  latestVersion(): Promise<string>
  records(version: string): AsyncIterable<RegistryRecord> | Iterable<RegistryRecord>
}

type ProviderRow = Database['public']['Tables']['external_providers']['Insert']

/** Null for entries that must not be stored: natural persons, other trades, unknown places, units. */
export function toProviderRow(record: RegistryRecord, source: RegistrySource, version: string, checkedAt: string): ProviderRow | null {
  const number = registrationNumber(record.registrationNumber)
  const code = skdCode(record.skdCode)
  const name = record.businessName.trim()
  if (!number || !code || name.length < 2 || name.length > 300) return null
  if (!isLegalEntity(record.legalForm, name)) return null
  const categories = categoriesForSkd(code)
  const postalCode = /^[1-9]\d{3}$/.test(record.postalCode ?? '') ? record.postalCode! : null
  const point = locateCity(`${postalCode ?? ''} ${record.city}`.trim())
  if (categories.length === 0 || !point || !record.city.trim()) return null

  return {
    registration_number: number,
    business_name: name,
    legal_form: record.legalForm,
    skd_code: code,
    category_slugs: categories,
    city: record.city.trim(),
    postal_code: postalCode,
    ...point,
    status: record.active ? 'active' : 'inactive',
    source: source.id,
    source_url: source.url,
    source_version: version,
    checked_at: checkedAt,
  }
}

/**
 * Takes over the latest edition of a public register. Safe to repeat: entries are keyed by the
 * registration number, an edition already taken over is not downloaded again, two runs never
 * overlap, and no more than MAX_RUNS_PER_DAY reach the source. Throws after recording a failure;
 * entries already stored then stay as they were.
 */
export async function syncExternalProviders(source: RegistrySource) {
  const runs = () => supabaseAdmin.from('external_provider_sync_runs')
  const now = new Date()

  // A run that was cut off must not block the next ones forever
  const stale = await runs()
    .update({ status: 'failed', error: 'interrupted', finished_at: now.toISOString() })
    .eq('source', source.id).eq('status', 'running')
    .lt('started_at', new Date(now.getTime() - STALE_RUN_MS).toISOString())
  if (stale.error) throw new Error(`Sync runs: ${stale.error.message}`)

  const today = await runs().select('id').eq('source', source.id).gte('started_at', `${now.toISOString().slice(0, 10)}T00:00:00Z`)
  if (today.error) throw new Error(`Sync runs: ${today.error.message}`)
  if (today.data.length >= MAX_RUNS_PER_DAY) return { status: 'daily_limit' as const }

  const claimed = await runs().insert({ source: source.id, started_at: now.toISOString() }).select('id').single()
  if (claimed.error?.code === '23505') return { status: 'already_running' as const }
  if (claimed.error) throw new Error(`Sync runs: ${claimed.error.message}`)

  const finish = async (fields: Database['public']['Tables']['external_provider_sync_runs']['Update']) => {
    const { error } = await runs().update({ ...fields, finished_at: new Date().toISOString() }).eq('id', claimed.data.id)
    if (error) throw new Error(`Sync runs: ${error.message}`)
  }

  try {
    const version = await source.latestVersion()
    const { data: last, error: lastError } = await runs()
      .select('source_version').eq('source', source.id).eq('status', 'completed')
      .order('started_at', { ascending: false }).limit(1).maybeSingle()
    if (lastError) throw new Error(`Sync runs: ${lastError.message}`)

    if (last?.source_version && version < last.source_version) {
      throw new Error(`Edition ${version} is older than ${last.source_version}`)
    }
    if (last?.source_version === version) {
      // Still the latest edition, so what it says is still confirmed
      const { error } = await supabaseAdmin.from('external_providers')
        .update({ checked_at: now.toISOString() }).eq('source', source.id).eq('source_version', version)
      if (error) throw new Error(`External providers: ${error.message}`)
      await finish({ status: 'unchanged', source_version: version })
      return { status: 'unchanged' as const, version }
    }

    const rows = new Map<string, ProviderRow>()
    let skipped = 0
    for await (const record of source.records(version)) {
      const row = toProviderRow(record, source, version, now.toISOString())
      if (row) rows.set(row.registration_number, row)
      else skipped++
    }

    const known = await supabaseAdmin.from('external_providers')
      .select('id', { count: 'exact', head: true }).eq('source', source.id).eq('status', 'active')
    if (known.error) throw new Error(`External providers: ${known.error.message}`)
    if (rows.size === 0 || rows.size < (known.count ?? 0) * MIN_SHARE_OF_KNOWN) {
      throw new Error(`Edition ${version} has only ${rows.size} usable entries, ${known.count ?? 0} are known`)
    }

    const all = [...rows.values()]
    for (let i = 0; i < all.length; i += BATCH) {
      const { error } = await supabaseAdmin.from('external_providers')
        .upsert(all.slice(i, i + BATCH), { onConflict: 'registration_number' })
      if (error) throw new Error(`External providers: ${error.message}`)
    }

    // No longer published, or no longer in one of our trades: do not show
    const retired = await supabaseAdmin.from('external_providers')
      .update({ status: 'unknown' }, { count: 'exact' })
      .eq('source', source.id).eq('status', 'active').neq('source_version', version)
    if (retired.error) throw new Error(`External providers: ${retired.error.message}`)

    const counts = { imported: all.length, skipped, retired: retired.count ?? 0 }
    await finish({ status: 'completed', source_version: version, ...counts })
    return { status: 'completed' as const, version, ...counts }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await finish({ status: 'failed', error: message.slice(0, 500) }).catch((e) => console.error('[external-providers]', e))
    throw error
  }
}
