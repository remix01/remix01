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
// The law requires the name to say so
const CLOSING = /\bv\s+(stečaju|likvidaciji|prisilni likvidaciji)/i

// Column names of the "ožji nabor" in the official description of PRS data structures
const COLUMNS = ['MATICNA', 'POPOLNO_IME', 'OBLIKA_SIF', 'OBLIKA', 'GLAVNA_DEJAVNOST_SKD', 'NASELJE', 'POSTNA_STEVILKA', 'POSTNI_KRAJ'] as const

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
        timeoutMs: 60_000,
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
  const header = (rows.next().value ?? []).map((name: string) => name.trim().toUpperCase())
  const missing = COLUMNS.filter((name) => !header.includes(name))
  if (missing.length > 0) throw new Error(`AJPES: the file has no column ${missing.join(', ')}; it has ${header.join(', ').slice(0, 300)}`)
  const at = Object.fromEntries(header.map((name: string, i: number) => [name, i]))

  let line = 1
  for (const row of rows) {
    line++
    if (row.length !== header.length) throw new Error(`AJPES: row ${line} has ${row.length} fields, the header has ${header.length}`)
    const get = (name: string) => row[at[name]]?.trim() ?? ''
    if (!COMPANY_FORMS.has(get('OBLIKA_SIF'))) continue
    const name = get('POPOLNO_IME')
    yield {
      registrationNumber: get('MATICNA'),
      businessName: name,
      legalForm: get('OBLIKA'),
      skdCode: get('GLAVNA_DEJAVNOST_SKD'),
      city: get('NASELJE') || get('POSTNI_KRAJ'),
      postalCode: get('POSTNA_STEVILKA'),
      active: get('ZBRISANO') !== 'D' && !CLOSING.test(name),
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
