// Made-up test data for staging: categories, one customer, craftsmen in Ljubljana.
// Usage: NEXT_PUBLIC_SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… STAGING_TEST_PASSWORD=… node scripts/staging/seed.mjs
// Painting gets 1 matching craftsman, plumbing 2, electrical work 4, tiling none.
import { createClient } from '@supabase/supabase-js'

const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, STAGING_TEST_PASSWORD: password } = process.env
if (!url || !key || !password) throw new Error('Set NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and STAGING_TEST_PASSWORD')
if (url.includes('whabaeatixtymbccwigu') || !/^https:\/\/[a-z]{20}\.supabase\.co\/?$|^http:\/\/127\.0\.0\.1[:/]/.test(url)) {
  throw new Error('Not a staging database')
}

const db = createClient(url, key, { auth: { persistSession: false } })
const must = ({ data, error }) => {
  if (error) throw new Error(error.message)
  return data
}

const CATEGORIES = [
  ['varovanje', 'Varovanje'], ['gradbena-dela', 'Gradbena dela'], ['vodovodna-dela', 'Vodovodna dela'],
  ['elektrika', 'Elektrika'], ['slikopleskarstvo', 'Slikopleskarstvo'], ['tesarstvo', 'Tesarstvo'],
  ['kljucavnicarstvo', 'Ključavničarstvo'], ['ogrevanje-klima', 'Ogrevanje in klimatizacija'], ['tlakovanje', 'Tlakovanje'],
  ['fasaderstvo', 'Fasaderstvo'], ['selitev', 'Selitvene storitve'], ['stresna-dela', 'Strešna dela'],
  ['ciscenje', 'Čiščenje'], ['keramika', 'Keramičarska dela'], ['vrtnarstvo', 'Vrtnarstvo'],
  ['pohistvo', 'Pohištveni servis'], ['sanacija-vlage', 'Sanacija vlage'], ['kleparstvo', 'Kleparstvo'],
  ['mizarstvo', 'Mizarstvo'], ['vzdrzevanje-popravila', 'Vzdrževanje & popravila'],
].map(([slug, name], i) => ({ slug, name, is_active: true, sort_order: i }))
const categories = must(await db.from('categories').upsert(CATEGORIES, { onConflict: 'slug' }).select('id, slug'))
const categoryId = (slug) => categories.find((category) => category.slug === slug).id

const accounts = must(await db.auth.admin.listUsers({ perPage: 1000 })).users
async function user(name, role, first, last) {
  const email = `${name}@staging.invalid`
  const known = accounts.find((account) => account.email === email)
  const id = known?.id ?? must(await db.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { first_name: first, last_name: last },
  })).user.id
  must(await db.from('profiles').upsert({ id, email, role, first_name: first, last_name: last }))
  return id
}

await user('narocnik', 'narocnik', 'Testni', 'Naročnik')
const craftsmen = [['slikopleskarstvo', 1], ['vodovodna-dela', 2], ['elektrika', 4]]
for (const [slug, count] of craftsmen) {
  for (let i = 1; i <= count; i++) {
    const id = await user(`${slug}-${i}`, 'obrtnik', 'Testni', `Mojster ${i}`)
    must(await db.from('profiles').update({ location_city: 'Ljubljana' }).eq('id', id))
    must(await db.from('obrtnik_profiles').upsert({
      id, business_name: `TEST ${slug} ${i}`, is_verified: true, verification_status: 'verified',
      is_available: true, avg_rating: 4.5, response_time_hours: 2, service_radius_km: 25,
      location_city: 'Ljubljana', category_id: categoryId(slug),
    }))
    must(await db.from('obrtnik_categories').upsert({ obrtnik_id: id, category_id: categoryId(slug) }, { onConflict: 'obrtnik_id,category_id' }))
  }
}
console.log(`${categories.length} categories, 1 customer, 7 craftsmen`)
