export const PUBLIC_PHONE_LABEL = 'Javno prikaži mojo poslovno telefonsko številko'
export const PUBLIC_PHONE_TEXT =
  'Številko bo na vašem javnem profilu videl vsak obiskovalec. Vpišite poslovno številko, ne zasebne. ' +
  'Prikaz lahko kadar koli izklopite. Shranimo vsako izbiro in njen datum.'
/** Recorded with every choice. Change it whenever the label or the text changes. */
export const PUBLIC_PHONE_TEXT_VERSION = '2026-12-29'

/** "041 123 456" → "+38641123456"; null when it is not a phone number. */
export function toInternationalPhone(value: string): string | null {
  const phone = value.trim().replace(/[\s()/.-]/g, '').replace(/^00/, '+').replace(/^0/, '+386')
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null
}
