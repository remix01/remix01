import 'server-only'
import { inflateRawSync } from 'node:zlib'
import { fetchWithRetry } from '@/lib/fetchWithRetry'
import type { RegistryRecord, RegistrySource } from './sync'

/**
 * AJPES restHVD_PRS: the documented, free service with companies from the Slovenian business
 * register, licensed CC BY 4.0. It has no sole traders. See docs/EXTERNAL_PROVIDERS.md.
 */
const CSV_URL = 'https://www.ajpes.si/restHVD_PRS/csv'
const OK = 2000
const MAX_UNPACKED = 300 * 1024 * 1024

// d.o.o., d.d., k.d.d., SE. Left out: public companies and institutes, branches and units.
const COMPANY_FORMS = new Set(['103', '104', '105', '117'])
// The law requires the name to say so; some names do before the insolvency column does
const CLOSING = /\bv\s+(stečaju|likvidaciji|prisilni likvidaciji)/i
const NOT_OPERATING = '2' // "Poslovni subjekt ne posluje"

// Checked against the real file of 28 December 2026. The official documents name them differently.
const COLUMNS = {
  number: 'Matična številka',
  name: 'Popolno ime',
  formCode: 'Šifra pravnoorganizacijske oblike',
  form: 'Pravnoorganizacijska oblika',
  activity: 'Šifra glavne dejavnosti',
  town: 'Naselje',
  postalCode: 'Poštna št.',
  postTown: 'Poštni kraj',
  operating: 'Šifra aktivnosti',
  insolvency: 'Vrsta insolventnosti',
} as const

export function ajpesSource(apiKey: string): RegistrySource {
  return {
    id: 'AJPES, Poslovni register Slovenije',
    url: 'https://www.ajpes.si/Registri/Poslovni_register/Ponovna_uporaba',
    // The file is made on request, so its edition is the day
    latestVersion: async () => new Date().toISOString().slice(0, 10),
    async *records() {
      const result = await fetchWithRetry<{ status: number; payload: string | null }>(CSV_URL, {
        method: 'POST',
        headers: { API_KEY: apiKey, Accept: 'application/json' },
        cache: 'no-store',
        // The service took 75 seconds for the file. Two attempts fit into the 300 seconds of the job.
        timeoutMs: 120_000,
        retries: 1,
        initialDelayMs: 1000,
        requestLabel: 'ajpes-hvd-csv',
      })
      if (!result.ok) throw new Error(`AJPES: ${result.reason} (${result.status ?? 'no answer'})`)
      const { status, payload } = result.data
      // Not the message: for a refused key it repeats the key, and errors are stored and logged
      if (status !== OK || !payload) throw new Error(`AJPES: the service answered with status ${status}`)
      yield* parseCompanies(decode(unzipFirst(Buffer.from(payload, 'base64'))))
    },
  }
}

export function* parseCompanies(csv: string): Generator<RegistryRecord> {
  const rows = parseCsv(csv)
  const header = (rows.next().value ?? []).map((name: string) => name.trim())
  const missing = Object.values(COLUMNS).filter((name) => !header.includes(name))
  if (missing.length > 0) throw new Error(`AJPES: the file has no column ${missing.join(', ')}; it has ${header.join(', ').slice(0, 300)}`)
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([key, name]) => [key, header.indexOf(name)]))

  let line = 1
  for (const row of rows) {
    line++
    if (row.length !== header.length) throw new Error(`AJPES: row ${line} has ${row.length} fields, the header has ${header.length}`)
    const get = (key: keyof typeof COLUMNS) => row[at[key]].trim()
    if (!COMPANY_FORMS.has(get('formCode'))) continue
    const name = get('name')
    yield {
      registrationNumber: get('number'),
      businessName: name,
      legalForm: get('form'),
      skdCode: get('activity'),
      city: get('town') || get('postTown'),
      postalCode: get('postalCode'),
      // Deleted companies are not in the file at all, so the sync retires them
      active: get('operating') !== NOT_OPERATING && !get('insolvency') && !CLOSING.test(name),
    }
  }
}

/** Quoted fields may contain the delimiter, doubled quotes and line breaks. */
function* parseCsv(text: string): Generator<string[]> {
  const firstLine = text.slice(0, text.search(/\r?\n|$/))
  const delimiter = [';', ',', '\t', '|'].reduce((a, b) => (firstLine.split(b).length > firstLine.split(a).length ? b : a))
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') field += c
      else if (text[i + 1] === '"') { field += '"'; i++ }
      else quoted = false
    } else if (c === '"' && field === '') quoted = true
    else if (c === delimiter) { row.push(field); field = '' }
    else if (c === '\n') {
      row.push(field.replace(/\r$/, ''))
      if (row.length > 1) yield row
      row = []
      field = ''
    } else field += c
  }
  // Otherwise the rest of the file would be one field, and its companies would look deleted
  if (quoted) throw new Error('AJPES: a quote is not closed')
  if (row.length > 0) yield [...row, field]
}

function decode(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1250').decode(bytes)
  }
}

/** Content of the first file in a ZIP archive, read through its central directory. */
export function unzipFirst(zip: Buffer): Buffer {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  if (end < 0) throw new Error('AJPES: the answer is not a ZIP file')
  const entry = zip.readUInt32LE(end + 16)
  const method = zip.readUInt16LE(entry + 10)
  const size = zip.readUInt32LE(entry + 20)
  const local = zip.readUInt32LE(entry + 42)
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
  const data = zip.subarray(start, start + size)
  if (method === 0) return data
  if (method !== 8) throw new Error(`AJPES: unknown ZIP method ${method}`)
  return inflateRawSync(data, { maxOutputLength: MAX_UNPACKED })
}
