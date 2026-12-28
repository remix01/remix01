// Copies supabase/migrations for an EMPTY staging project. Usage: node scripts/staging/prepare-migrations.mjs <target>
// The originals are production history and stay as they are. New Supabase projects refuse objects in the
// schema "realtime", so the copy keeps our one helper function in the schema "private".
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const PRODUCTION_REF = 'whabaeatixtymbccwigu'
// Exists only in production; later migrations grant rights to it
const ROLE = `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reporting') THEN CREATE ROLE reporting NOLOGIN NOINHERIT; END IF;
END $$;
`
const source = resolve(import.meta.dirname, '../../supabase/migrations')
const target = process.argv[2] && resolve(process.argv[2])
if (!target || target === source || target.startsWith(resolve(source, '..'))) {
  throw new Error('Give a target folder outside supabase/')
}

mkdirSync(target, { recursive: true })
if (readdirSync(target).length > 0) throw new Error(`${target} is not empty`)

let moved = 0
let urls = 0
for (const name of readdirSync(source).filter((file) => file.endsWith('.sql')).sort()) {
  let sql = readFileSync(join(source, name), 'utf8')
  sql = sql.replaceAll('realtime.liftgo_is_participant', () => (moved++, 'private.liftgo_is_participant'))
  // The welcome e-mail triggers would call the function of production
  sql = sql.replaceAll(`https://${PRODUCTION_REF}.supabase.co`, () => (urls++, 'https://staging.invalid'))
  // Links in the e-mails, and the function that would write to GitHub
  sql = sql.replaceAll(/https:\/\/(?:www\.)?(?:liftgo\.net|[a-z0-9-]+\.vercel\.app|api\.github\.com)/g, () => (urls++, 'https://staging.invalid'))
  const outside = sql.match(/https?:\/\/(?!staging\.invalid)[a-z0-9.-]+/i)
  if (outside) throw new Error(`${name} still names ${outside[0]}`)
  if (sql.includes(PRODUCTION_REF)) throw new Error(`${name} still names the production project`)
  if (name.startsWith('20260329084700')) {
    sql = `CREATE SCHEMA IF NOT EXISTS private;\nGRANT USAGE ON SCHEMA private TO authenticated;\n${ROLE}\n${sql}`
  }
  writeFileSync(join(target, name), sql)
}
if (moved === 0) throw new Error('The realtime function was not found; check this script')
console.log(`Copied to ${target}: ${moved} references moved to "private", ${urls} outside addresses removed`)
