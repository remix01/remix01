/**
 * Columns of a craftsman that may leave the server for people other than the
 * craftsman. Mirrors the column grants in
 * supabase/migrations_after_release/20261224190000_restrict_craftsman_columns.sql:
 * `select('*')` on obrtnik_profiles is refused for user sessions.
 *
 * Never add billing (stripe_*), contact (phone, email), moderation
 * (blocked_reason, certificate_urls) or lead-quota columns here.
 */
export const CRAFTSMAN_PUBLIC_COLUMNS =
  'id, business_name, description, tagline, ajpes_id, is_verified, verification_status, avg_rating, total_reviews, response_time_hours, is_available, created_at, subscription_tier, portfolio_cover_url, hourly_rate, service_radius_km, years_experience, working_since, website_url, facebook_url, instagram_url, location_city, category_id, vacation_mode'

/** Public part of the craftsman's row in `profiles`. No e-mail or phone. */
export const CRAFTSMAN_PUBLIC_PROFILE_COLUMNS =
  'id, first_name, last_name, full_name, avatar_url, location_city, location_region'

/**
 * Contact card for the customer whose request the craftsman answered. Only use
 * it with the user's own client: row level security decides who may read it.
 */
export const CRAFTSMAN_CONTACT_PROFILE_COLUMNS =
  'id, first_name, last_name, full_name, avatar_url, location_city, location_region, email, phone'
