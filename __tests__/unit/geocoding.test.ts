import { geocodeLocation } from '@/lib/google/geocoding'

let hasKey = true
jest.mock('@/lib/env', () => ({ env: { GOOGLE_MAPS_API_KEY: 'test-key' }, hasGoogleMaps: () => hasKey }))

const fetchMock = jest.fn()
const place = (city: string, lat: number, lng: number, country = 'SI', types = ['locality']) => ({
  types, formatted_address: city, place_id: `id-${city}`, geometry: { location: { lat, lng } },
  address_components: [
    { types: ['locality'], long_name: city, short_name: city },
    { types: ['country'], long_name: country, short_name: country },
  ],
})
const answer = (status: string, results: unknown[] = []) =>
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ status, results }) })

let warn: jest.SpyInstance
beforeEach(() => {
  hasKey = true
  fetchMock.mockReset()
  global.fetch = fetchMock
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => warn.mockRestore())

describe('geocodeLocation', () => {
  it.each(['Ljubljana', 'Bled', 'Kranj', 'Celje', 'Maribor'])('answers %s without a paid call', async (town) => {
    expect(await geocodeLocation(town.toUpperCase())).toMatchObject({ city: town, lat: expect.any(Number) })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does nothing without a key', async () => {
    hasKey = false
    expect(await geocodeLocation('Ljubljana')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks Google for other places, in Slovenia only and with a time limit', async () => {
    answer('OK', [place('Zgornji Kašelj', 46.05, 14.6)])
    expect(await geocodeLocation('Zgornji Kašelj')).toMatchObject({ city: 'Zgornji Kašelj', lat: 46.05, lng: 14.6 })
    const [url, init] = fetchMock.mock.calls[0]
    expect(new URL(url).searchParams.get('components')).toBe('country:SI')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it.each([
    ['a place abroad', [place('Zagreb', 45.81, 15.98, 'HR')]],
    ['the whole country, which stands for "not found"', [place('Slovenija', 46.15, 14.99, 'SI', ['country', 'political'])]],
    ['two places of the same name', [place('Šmarje', 45.5, 13.72), place('Šmarje', 45.9, 15.3)]],
  ])('refuses %s', async (_name, results) => {
    answer('OK', results)
    expect(await geocodeLocation('Neznani kraj')).toBeNull()
  })

  it('takes several results for one place', async () => {
    answer('OK', [place('Vas', 46.0, 14.5), place('Vas', 46.01, 14.51)])
    expect(await geocodeLocation('Neznani kraj')).toMatchObject({ city: 'Vas' })
  })

  it.each([
    ['REQUEST_DENIED', () => answer('REQUEST_DENIED')],
    ['OVER_QUERY_LIMIT', () => answer('OVER_QUERY_LIMIT')],
    ['HTTP 503', () => fetchMock.mockResolvedValue({ ok: false, status: 503 })],
    ['TimeoutError', () => fetchMock.mockRejectedValue(new DOMException('late', 'TimeoutError'))],
  ])('reports %s without the address or the key', async (reason, fail) => {
    fail()
    expect(await geocodeLocation('Skrivna ulica 7')).toBeNull()
    const logged = warn.mock.calls.flat().join(' ')
    expect(logged).toContain(reason)
    expect(logged).not.toMatch(/Skrivna|test-key/)
  })

  it('logs why Google refused, with the key masked', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ status: 'REQUEST_DENIED', results: [], error_message: 'Key test-key: referer restrictions' }) })
    expect(await geocodeLocation('Neznani kraj')).toBeNull()
    expect(warn.mock.calls.flat().join(' ')).toContain('Key ***: referer restrictions')
  })

  it.each([
    'Jesenice, Češka', 'Češka, Jesenice', 'Jesenice, CZ', 'jesenice, cz', 'CZ, Jesenice', 'Jesenice CZ', 'Jesenice (CZ)',
    'CZ-26601 Jesenice', 'Jesenice, Češka, Evropa', 'Češka - Jesenice', 'Brezovica, SK', 'Kranj, HRV',
  ])('neither answers nor asks Google about %s, which is abroad', async (text) => {
    expect(await geocodeLocation(text)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stays silent when the place does not exist', async () => {
    answer('ZERO_RESULTS')
    expect(await geocodeLocation('Neznani kraj')).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })
})
