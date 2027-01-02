import { maskContacts, maskContactsAndStreet } from '@/lib/ai/mask-contacts'

const M = '[ODSTRANJENO]'
it.each(['041 123 456', '041123456', '+386 41 123 456', '00386 41 123 456', '01/234-56-78', 'ana.novak@example.si', 'SI56 1910 0000 0123 438', 'geslo: skrivnost'])('hides %s', (text) => {
  expect(maskContacts(`Kličite ${text} danes`)).toBe(`Kličite ${M} danes`)
})

it.each(['Slovenska cesta 12', 'Ulica heroja Tineta 4 a', 'Trg republike 3', 'Dunajska c. 156'])('hides the address %s', (text) => {
  expect(maskContactsAndStreet(`Streha, ${text}, Kranj`)).toBe(`Streha, ${M}, Kranj`)
})

it.each(['Menjava 12 oken v hiši', 'Keramika 60x60, 25 m2', 'Tlakovana pot do hiše', 'Potrebujem 3 vrata', 'Kopalnica 8 m2', 'Popravilo strehe 2027'])('leaves %s', (text) => {
  expect(maskContactsAndStreet(text)).toBe(text)
})

it('is fast on long text', () => {
  const start = Date.now()
  for (const piece of ['A ', 'cesta ', 'Ulica a ', '0 1 ', 'a@']) maskContactsAndStreet(piece.repeat(50_000))
  expect(Date.now() - start).toBeLessThan(3000)
})
