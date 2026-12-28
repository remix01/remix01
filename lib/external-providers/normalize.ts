/** Rules that decide whether two entries are the same business and which entries may be stored. */

/**
 * The 7-digit registration number of the business. The register writes 10 digits, the last three
 * of which are the unit ("000" is the business itself). Null for units and for anything else.
 */
export function registrationNumber(value: unknown): string | null {
  const digits = String(value ?? '').replace(/[\s.-]/g, '')
  if (/^\d{7}$/.test(digits)) return digits
  return /^\d{7}000$/.test(digits) ? digits.slice(0, 7) : null
}

const LEGAL_SUFFIX = /\b(?:d\s?o\s?o|d\s?d|d\s?n\s?o|k\s?d|s\s?p|z\s?o\s?o|z\s?b\s?o)\b/g

/** "ELEKTRO NOVAK, elektroinštalacije, d.o.o." and "Elektro Novak" → the same text */
export function businessNameKey(name: string | null | undefined): string {
  return (name ?? '')
    .split(',')[0]
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(LEGAL_SUFFIX, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Companies and cooperatives only. The name of a sole trader is the name of a person, so sole
 * traders and other natural persons are not stored at all.
 */
export function isLegalEntity(legalForm: string, businessName: string): boolean {
  if (/\bs\.?\s?p\.?(?![\p{L}\d])/iu.test(businessName)) return false
  if (/podjetnik|fizičn|posameznik|kmet|sobodajal/i.test(legalForm)) return false
  return /družb|zadrug|\bd\.\s?(?:o\.\s?o|d|n\.\s?o)\./i.test(legalForm)
}
