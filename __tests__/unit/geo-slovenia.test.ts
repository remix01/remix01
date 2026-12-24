import { distanceKm, locateCity, normalizeCity, toCoordinates } from '@/lib/geo/slovenia'

describe('Slovenian locations', () => {
  it.each([
    ['4208 ŠENČUR', 'Šenčur'], ['ljubljana', 'Ljubljana'], ['Ljubljana - Šiška', 'Ljubljana'],
    ['Dunajska cesta 5, 1000 Ljubljana', 'Ljubljana'], ['SI-2000 Maribor', 'Maribor'],
    ['Skofja Loka', 'Škofja Loka'], ['1117 Ljubljana', 'Ljubljana'], ['Kranj, Slovenija', 'Kranj'],
  ])('%s is %s', (text, town) => {
    expect(locateCity(text)).not.toBeNull()
    expect(locateCity(text)).toEqual(locateCity(town))
  })

  it('returns null for what it does not know', () => {
    for (const text of [null, '', 'Zgornji Kašelj', 'Zagreb', '9999']) expect(locateCity(text)).toBeNull()
  })

  it('normalises and measures', () => {
    expect(normalizeCity('4208 ŠENČUR')).toBe('sencur')
    expect(distanceKm(locateCity('Ljubljana')!, locateCity('Maribor')!)).toBeGreaterThan(95)
    expect(toCoordinates(0, 0)).toBeNull()
    expect(toCoordinates('46.05', '14.5')).toEqual({ lat: 46.05, lng: 14.5 })
  })
})
