type Row = Record<string, any>

/** In-memory stand-in for the few PostgREST calls the tests need. */
export function fakeSupabase(tables: Record<string, Row[]>, unique: Record<string, string> = {}) {
  const writes: Array<{ table: string; op: string; payload: any }> = []

  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = []
    let op = 'select'
    let payload: any
    let max = Infinity
    let first = 0
    let key = 'id'

    const conflicts = () => {
      const column = unique[table]
      const added = Array.isArray(payload) ? payload : [payload]
      return op === 'insert' && !!column && added.some((a: Row) => (tables[table] ?? []).some((r) => r[column] === a[column]))
    }
    const duplicate = { data: null, error: { code: '23505', message: 'duplicate key' } }
    const run = () => {
      const rows = (tables[table] ??= [])
      if (op === 'insert') {
        const added = (Array.isArray(payload) ? payload : [payload]).map((r: Row) => ({ id: `new-${rows.length}`, ...r }))
        rows.push(...added)
        writes.push({ table, op, payload })
        return added
      }
      if (op === 'upsert') {
        for (const row of payload as Row[]) {
          const known = rows.find((r) => r[key] === row[key])
          if (known) Object.assign(known, row)
          else rows.push({ ...row })
        }
        writes.push({ table, op, payload })
        return payload
      }
      const hits = rows.filter((row) => filters.every((f) => f(row)))
      if (op === 'update') {
        writes.push({ table, op, payload })
        hits.forEach((row) => Object.assign(row, payload))
      }
      // Copies, as from a real database: later updates must not change them
      return hits.slice(first, max).map((row) => ({ ...row }))
    }
    const result = () => {
      const data = run()
      return { data, error: null, count: data.length }
    }
    const one = (required: boolean) => {
      if (conflicts()) return Promise.resolve(duplicate)
      const [row] = run()
      return Promise.resolve({ data: row ?? null, error: row || !required ? null : { message: 'no rows', code: 'PGRST116' } })
    }

    const q: any = {
      select: () => q,
      insert: (p: any) => ((op = 'insert'), (payload = p), q),
      update: (p: any) => ((op = 'update'), (payload = p), q),
      eq: (c: string, v: any) => (filters.push((r) => r[c] === v), q),
      neq: (c: string, v: any) => (filters.push((r) => r[c] !== v), q),
      is: (c: string, v: any) => (filters.push((r) => (r[c] ?? null) === v), q),
      in: (c: string, v: any[]) => (filters.push((r) => v.includes(r[c])), q),
      lt: (c: string, v: any) => (filters.push((r) => r[c] < v), q),
      lte: (c: string, v: any) => (filters.push((r) => r[c] <= v), q),
      gt: (c: string, v: any) => (filters.push((r) => r[c] > v), q),
      not: (c: string) => (filters.push((r) => r[c] !== null && r[c] !== undefined), q),
      gte: (c: string, v: any) => (filters.push((r) => r[c] >= v), q),
      contains: (c: string, v: any[]) => (filters.push((r) => v.every((x) => r[c]?.includes(x))), q),
      range: (from: number, to: number) => ((first = from), (max = to + 1), q),
      upsert: (p: any, o: { onConflict: string }) => ((op = 'upsert'), (payload = p), (key = o.onConflict), q),
      or: () => q,
      order: () => q,
      limit: (n: number) => ((max = n), q),
      single: () => one(true),
      maybeSingle: () => one(false),
      then: (ok: any, bad: any) => Promise.resolve(conflicts() ? duplicate : result()).then(ok, bad),
    }
    return q
  }

  return { client: { from }, writes, tables }
}
