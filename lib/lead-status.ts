export const CANONICAL_LEAD_STATUSES = [
  'new',
  'matched',
  'contacted',
  'in_progress',
  'completed',
  'cancelled',
  'expired',
  'v_izvedbi',
  'sporno',
  'ocenjeno',
  'arhivirano',
  'unknown',

] as const

export type CanonicalLeadStatus = (typeof CANONICAL_LEAD_STATUSES)[number]

const LEGACY_TO_CANONICAL_STATUS: Record<string, CanonicalLeadStatus> = {
  v_izvedbi: 'v_izvedbi',
  sporno: 'sporno',
  ocenjeno: 'ocenjeno',
  arhivirano: 'arhivirano',
  unknown: 'unknown',
  new: 'new',
  matched: 'matched',
  contacted: 'contacted',
  in_progress: 'in_progress',
  completed: 'completed',
  cancelled: 'cancelled',
  expired: 'expired',

  odprto: 'new',
  dodeljeno: 'matched',
  v_teku: 'in_progress',
  zakljuceno: 'completed',
  zaključeno: 'completed',
  preklicano: 'cancelled',

  open: 'new',
  opened: 'new',
  accepted: 'contacted',
  quoted: 'contacted',
}

const STATUS_LABELS_SL: Record<CanonicalLeadStatus, string> = {
  new: 'Odprto',
  matched: 'Dodeljeno',
  v_izvedbi: 'V izvedbi',
  sporno: 'Sporno',
  ocenjeno: 'Ocenjeno',
  arhivirano: 'Arhivirano',
  unknown: 'Neznano',

  contacted: 'Kontaktirano',
  in_progress: 'V teku',
  completed: 'Zaključeno',
  cancelled: 'Preklicano',
  expired: 'Poteklo',
}

export function toCanonicalLeadStatus(rawStatus: string | null | undefined): CanonicalLeadStatus {
  const normalized = (rawStatus || '').trim().toLowerCase()
  return Object.hasOwn(LEGACY_TO_CANONICAL_STATUS, normalized) ? LEGACY_TO_CANONICAL_STATUS[normalized] : 'unknown'
}

export function toLegacyInquiryStatus(status: CanonicalLeadStatus) {
  switch (status) {
    case 'new':
      return 'odprto'
    case 'matched':
      return 'dodeljeno'
    case 'unknown':
      throw new Error('Neznan status povpraševanja')
    default:
      return status
    case 'contacted':
    case 'in_progress':
      return 'v_teku'
    case 'completed':
      return 'zakljuceno'
    case 'cancelled':
    case 'expired':
      return 'preklicano'
  }
}

export function getLeadStatusLabelSl(status: CanonicalLeadStatus): string {
  return STATUS_LABELS_SL[status]
}

export function isCanonicalLeadStatus(value: string): value is CanonicalLeadStatus {
  return (CANONICAL_LEAD_STATUSES as readonly string[]).includes(value)
}
