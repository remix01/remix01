import { resolveCategory } from '@/lib/categories/resolve'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { SERVICE_AREA_DEFAULTS } from '@/lib/types/service-areas'
import { parseWorkArea } from './work-area'

/** Highest radius the service_areas table accepts; matching has its own, lower limit */
const WHOLE_COUNTRY_RADIUS_KM = 200

export interface CraftsmanRegistration {
  firstName: string
  lastName: string
  phone: string
  companyName: string
  specialization: string
  locationCity?: string
  workArea: string
}

/** The account was there before this sign-up, so it must be neither changed nor removed. */
export class AccountExistsError extends Error {}

function check(step: string, error: { message: string } | null) {
  if (error) throw new Error(`${step}: ${error.message}`)
}

/**
 * Carries everything from the sign-up form into the profile, where the public page and
 * matching read it. The profile still waits for an administrator to verify it.
 * Throws when any part cannot be saved; the caller then removes the account.
 */
export async function createCraftsmanProfile(userId: string, form: CraftsmanRegistration) {
  // Signing up again before confirming the e-mail returns the first account, not a new one
  const { data: existing, error: readError } = await supabaseAdmin
    .from('profiles').select('role').eq('id', userId).maybeSingle()
  check('profiles', readError)
  if (existing?.role) throw new AccountExistsError()

  const category = await resolveCategory(form.specialization)
  const { places, wholeCountry } = parseWorkArea(form.workArea)

  const { error: craftsmanError } = await supabaseAdmin.from('obrtnik_profiles').insert({
    id: userId,
    business_name: form.companyName,
    description: 'Mojster brez opisa',
    // No category carries this name, so keep the craftsman's own words visible
    ...(category.autoAssigned ? { tagline: form.specialization } : {}),
    ...(wholeCountry ? { service_radius_km: WHOLE_COUNTRY_RADIUS_KM } : {}),
    // Everyone starts on START; the Stripe webhook upgrades the plan after payment
    subscription_tier: 'start',
    is_verified: false,
    verification_status: 'pending',
  })
  // Two submissions at once: the other one is creating this profile
  if (craftsmanError?.code === '23505') throw new AccountExistsError()
  check('obrtnik_profiles', craftsmanError)

  if (!category.autoAssigned) {
    const { error } = await supabaseAdmin
      .from('obrtnik_categories')
      .insert({ obrtnik_id: userId, category_id: category.id })
    check('obrtnik_categories', error)
  }

  if (places.length > 0) {
    const { error } = await supabaseAdmin.from('service_areas').insert(
      places.map((city) => ({ obrtnik_id: userId, city, ...SERVICE_AREA_DEFAULTS })),
    )
    check('service_areas', error)
  }

  // Last, because the change of role makes the database send the partner welcome e-mail
  const { error: profileError } = await supabaseAdmin
    .from('profiles')
    .update({
      role: 'obrtnik',
      full_name: `${form.firstName.trim()} ${form.lastName.trim()}`,
      phone: form.phone.trim(),
      ...(form.locationCity ? { location_city: form.locationCity } : {}),
    })
    .eq('id', userId)
    .select('id')
    .single()
  check('profiles', profileError)
}
