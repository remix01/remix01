import { parseWorkArea } from '@/lib/registration/work-area'

describe('parseWorkArea', () => {
  it.each([
    ['Ljubljana, Domžale, Kamnik', ['Ljubljana', 'Domžale', 'Kamnik']],
    ['Ljubljana in okolica', ['Ljubljana']],
    ['Kranj z okolico; Škofja  Loka', ['Kranj', 'Škofja Loka']],
    ['4208 Šenčur, šenčur', ['4208 Šenčur']],
    ['Novo mesto / Trebnje', ['Novo mesto', 'Trebnje']],
    ['Gorenjska', ['Gorenjska']],
    [' , ;', []],
  ])('%s', (text, places) => {
    expect(parseWorkArea(text)).toEqual({ places, wholeCountry: false })
  })

  it.each(['Slovenija', 'cela Slovenija', 'Celotna Slovenija', 'po vsej Sloveniji', 'Območje Slovenije'])(
    'whole country: %s', (text) => {
      expect(parseWorkArea(text)).toEqual({ places: [], wholeCountry: true })
    })

  it('keeps places next to the whole country, at most 10', () => {
    expect(parseWorkArea('Celje, vsa Slovenija')).toEqual({ places: ['Celje'], wholeCountry: true })
    expect(parseWorkArea(Array.from({ length: 12 }, (_, i) => `Kraj ${'abcdefghijkl'[i]}`).join(',')).places).toHaveLength(10)
  })
})
