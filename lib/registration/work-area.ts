import { normalizeCity } from '@/lib/geo/slovenia'

/** The profile page allows as many */
const MAX_AREAS = 10
const WHOLE_COUNTRY = /^((po|na|v) )?((vs|cel|celotn)[a-z]* )?(obmocj[a-z]* )?slovenij[a-z]*$/

const plain = (text: string) =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

export interface WorkArea {
  /** Places as typed, without repeats */
  places: string[]
  wholeCountry: boolean
}

/** "Ljubljana, Domžale in okolica" → places Ljubljana and Domžale. Adds nothing that was not typed. */
export function parseWorkArea(text: string): WorkArea {
  const places: string[] = []
  const seen = new Set<string>()
  let wholeCountry = false

  for (const part of text.split(/[,;\n/]|\s+in\s+/i)) {
    const place = part.replace(/\s+(z|s)\s+okolico$/i, '').replace(/\s+/g, ' ').trim().slice(0, 100)
    const name = plain(place)
    if (WHOLE_COUNTRY.test(name)) {
      wholeCountry = true
      continue
    }
    const key = normalizeCity(place) || name
    if (!name || /^(z |s )?okolic[ao]$/.test(name) || seen.has(key)) continue
    seen.add(key)
    places.push(place)
  }
  return { places: places.slice(0, MAX_AREAS), wholeCountry }
}
