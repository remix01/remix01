/** @jest-environment node */
import { readdirSync } from 'fs'
import { join } from 'path'

// supabase/README.md: this folder is the only source of truth for the schema
const files = readdirSync(join(process.cwd(), 'supabase/migrations')).sort()

describe('supabase/migrations', () => {
  it('uses 14-digit versions, as production does', () => {
    expect(files.filter((f) => !/^\d{14}_[a-z0-9_]+\.sql$/.test(f))).toEqual([])
  })

  it('has no version twice', () => {
    const versions = files.map((f) => f.slice(0, 14))
    expect(versions.filter((v, i) => versions.indexOf(v) !== i)).toEqual([])
  })
})
