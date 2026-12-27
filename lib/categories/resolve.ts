import { sanitizeText } from '@/lib/email/security'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { replacementCategorySlug } from './retired'

/** Holds inquiries whose service is not one of our categories, until an administrator sorts them. */
export const CATCH_ALL_CATEGORY_SLUG = 'vzdrzevanje-popravila'

export interface ResolvedCategory {
  id: string
  /** True when the name was not recognised and the catch-all category was used. */
  autoAssigned: boolean
}

const normalize = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Finds the active category with this name, else the catch-all category. Never creates one.
 * Throws when categories cannot be read or the catch-all category is missing.
 */
export async function resolveCategory(name: string): Promise<ResolvedCategory> {
  const { data, error } = await supabaseAdmin.from('categories').select('id, name, slug').eq('is_active', true)
  if (error) throw new Error(`Kategorij ni bilo mogoče prebrati: ${error.message}`)

  const replacement = replacementCategorySlug(name)
  const match = (data ?? []).find((c) => (replacement ? c.slug === replacement : normalize(c.name) === normalize(name)))
  if (match) return { id: match.id, autoAssigned: false }

  const catchAll = (data ?? []).find((c) => c.slug === CATCH_ALL_CATEGORY_SLUG)
  if (!catchAll) throw new Error(`Manjka aktivna kategorija "${CATCH_ALL_CATEGORY_SLUG}"`)
  return { id: catchAll.id, autoAssigned: true }
}

/**
 * Marks an inquiry that waits in the catch-all category. Pass the category name when the
 * customer gave it apart from the title, or the administrator would never see it.
 */
export function unsortedFields(category: ResolvedCategory | null, typedName?: string | null) {
  if (!category?.autoAssigned) return {}
  const name = typedName ? sanitizeText(typedName, 120) : ''
  return {
    category_auto_assigned: true,
    ...(name ? { admin_opomba: `Naročnik je vpisal kategorijo: ${name}` } : {}),
  }
}
