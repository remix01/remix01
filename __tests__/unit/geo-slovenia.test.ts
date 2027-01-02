import { distanceKm, knownTown, locateCity, normalizeCity, toCoordinates } from '@/lib/geo/slovenia'

describe('Slovenian locations', () => {
  it.each([
    ['4208 ŠENČUR', 'Šenčur'], ['ljubljana', 'Ljubljana'], ['Ljubljana - Šiška', 'Ljubljana'],
    ['Dunajska cesta 5, 1000 Ljubljana', 'Ljubljana'], ['SI-2000 Maribor', 'Maribor'],
    ['Skofja Loka', 'Škofja Loka'], ['1117 Ljubljana', 'Ljubljana'], ['Kranj, Slovenija', 'Kranj'],
    // Four digits that are not a postal code
    ['Slovenska cesta 2000, Ljubljana', 'Ljubljana'], ['Cesta 4000, 1000 Ljubljana', 'Ljubljana'], ['Domžale 1230', 'Domžale'],
    // Neither a country nor its code
    ['Ljubljana, SI', 'Ljubljana'], ['SI, Kranj', 'Kranj'], ['Češka ulica 5, Ljubljana', 'Ljubljana'], ['Šmarje pri Jelšah', 'Šmarje pri Jelšah'], ['IG', 'Ig'],
    // Two towns have this name; the postal code decides
    ['1290 Škocjan', 'Grosuplje'],
  ])('%s is %s', (text, town) => {
    expect(locateCity(text)).not.toBeNull()
    expect(locateCity(text)).toEqual(locateCity(town))
  })

  it('returns null for what it does not know', () => {
    for (const text of [null, '', 'Zgornji Kašelj', 'Zagreb', '9999', '10000 Zagreb', '1000 Bruselj, Belgija', 'Kranj, Hrvaška', 'Jesenice, Češka', 'Brezovica, Slovaška', 'Brezovica (Slovaška)']) expect(locateCity(text)).toBeNull()
  })

  it('normalises and measures', () => {
    expect(normalizeCity('4208 ŠENČUR')).toBe('sencur')
    expect(distanceKm(locateCity('Ljubljana')!, locateCity('Maribor')!)).toBeGreaterThan(95)
    expect(toCoordinates(0, 0)).toBeNull()
    expect(toCoordinates('46.05', '14.5')).toEqual({ lat: 46.05, lng: 14.5 })
  })

  it('names a town only when the text does', () => {
    expect(knownTown('4208 ŠENČUR')?.name).toBe('Šenčur')
    expect(knownTown('Dunajska cesta 5, 1000 Ljubljana')?.name).toBe('Ljubljana')
    for (const text of ['4208 Voklo', '1290 Škocjan', 'Zgornji Kašelj', '', null]) expect(knownTown(text)).toBeNull()
  })
})
