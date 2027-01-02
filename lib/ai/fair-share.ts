import { clip } from '@/lib/ai/untrusted'

/**
 * The same limit for all texts so that together they fit in `room`. Short texts stay whole and leave
 * their room to the others, so one long text cannot take the place of another. Infinity when all fit.
 */
export function fairLimit(sizes: number[], room: number): number {
  const ascending = [...sizes].sort((a, b) => a - b)
  for (const [i, size] of ascending.entries()) {
    const share = Math.max(0, Math.floor(room / (ascending.length - i)))
    if (size > share) return share
    room -= size
  }
  return Infinity
}

/** One line, so that a text cannot add a line that looks like the entry of somebody else. */
const oneLine = (text: unknown) => clip(String(text ?? '').replace(/\s+/g, ' '), Infinity)

/** Every entry as one line, each with a fair share of `max` characters. A cut line ends with … */
export function fairLines(entries: string[], max: number): { text: string; cut: number } {
  const lines = entries.map(oneLine)
  const limit = fairLimit(lines.map((line) => line.length), max - lines.length * 2) // … and the new line
  return { text: lines.map((line) => clip(line, limit)).join('\n'), cut: lines.filter((line) => line.length > limit).length }
}

export interface TranscriptMessage {
  senderId: string
  sender: string
  body: string
}

const NAME_MAX = 60
/** A message gets at least this much, otherwise older messages of the same person are left out. */
const MESSAGE_MIN = 60

/**
 * A conversation in at most `max` characters. The room is shared between the people first and between the
 * messages of each person second, so nobody can push the other side out with long or with many messages.
 */
export function fairTranscript(messages: TranscriptMessage[], max: number): { text: string; cut: number; omitted: number } {
  const rows = messages.map(({ senderId, sender, body }) => {
    const prefix = `${clip(oneLine(sender), NAME_MAX)}: `
    return { senderId, prefix, body: oneLine(body), fixed: prefix.length + 2 } // … and the new line
  })
  const people = [...new Set(rows.map((row) => row.senderId))].map((id) => rows.filter((row) => row.senderId === id))
  const total = (own: typeof rows) => own.reduce((sum, row) => sum + row.fixed + row.body.length, 0)
  const perPerson = fairLimit(people.map(total), max)

  const limits = new Map<(typeof rows)[number], number>()
  for (const own of people) {
    let room = Math.min(perPerson, total(own))
    const kept: typeof rows = []
    let least = 0
    for (const row of [...own].reverse()) { // the newest first
      least += row.fixed + Math.min(row.body.length, MESSAGE_MIN)
      if (least > room) break
      kept.push(row)
    }
    room -= kept.reduce((sum, row) => sum + row.fixed, 0)
    const limit = fairLimit(kept.map((row) => row.body.length), room)
    for (const row of kept) limits.set(row, limit)
  }

  const shown = rows.filter((row) => limits.has(row))
  return {
    text: shown.map((row) => row.prefix + clip(row.body, limits.get(row)!)).join('\n'),
    cut: shown.filter((row) => row.body.length > limits.get(row)!).length,
    omitted: rows.length - shown.length,
  }
}
