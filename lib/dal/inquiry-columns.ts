/**
 * Columns of an inquiry (`povprasevanja`) that a signed-in user may read. Mirrors the column
 * grants in supabase/migrations_after_release/20261227180000_restrict_inquiry_columns.sql:
 * `select('*')` on povprasevanja is refused for user sessions once it is applied.
 *
 * Never add contact (stranka_*), exact location (location_notes, lat, lng), attachments or
 * internal columns (admin_opomba, lead_fingerprint) here: craftsmen read open inquiries.
 */
export const INQUIRY_COLUMNS =
  'id, narocnik_id, obrtnik_id, category_id, kategorija, title, description, location_city, location_region, urgency, preferred_date_from, preferred_date_to, budget_min, budget_max, status, created_at, updated_at'
