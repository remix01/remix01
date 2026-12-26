/** Markup of the cards and the pre-filled form. Clicks are tested in a browser. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('@/components/ui/dialog', () => {
  const box = ({ children }: any) => children
  return { Dialog: box, DialogContent: box, DialogHeader: box, DialogTitle: box, DialogDescription: box }
})
jest.mock('@/components/ui/select', () => {
  const { createElement: h } = require('react')
  const box = ({ children }: any) => children ?? null
  return {
    Select: ({ value, children }: any) => h('div', { 'data-selected': value }, children),
    SelectItem: ({ value }: any) => h('i', { 'data-option': value }),
    SelectContent: box, SelectTrigger: () => null, SelectValue: () => null,
  }
})

import { HeroFormDialog } from '@/components/hero-form-dialog'
import { ConciergeCards } from '@/components/home/ConciergeCards'
import { missingDetails } from '@/lib/concierge/slot-names'
import type { ConciergeCard } from '@/lib/ai/structured-output'

const cards = (items: ConciergeCard[]) => renderToStaticMarkup(createElement(ConciergeCards, { cards: items, language: 'sl' }))
const form = (props = {}) => renderToStaticMarkup(createElement(HeroFormDialog, { open: true, onOpenChange: () => {}, ...props }))

it('renders the summary, rate and craftsmen', () => {
  const html = cards([
    { type: 'summary', title: 'Povzetek', slots: { location: 'Koper', category: 'Vodovodna dela' } },
    { type: 'price', label: 'Okvirna urna postavka', range_min: 35, range_max: 65, currency: 'EUR', unit: 'hour', note: 'Okvirno, po internih pravilih – ne zavezuje.' },
    { type: 'providers', title: 'Mojstri', providers: [
      { id: 'm1', name: 'Ana <b>', category: 'Vodovodna dela', city: 'Koper', rating: 4.5 },
      { id: 'm2', name: 'Bor', category: 'Vodovodna dela', city: null, rating: null },
    ] },
  ])
  expect(html).toContain('Lokacija')
  expect(html).not.toContain('Nujnost')
  expect(html).toContain('35–65 €/uro')
  expect(html).toContain('ne zavezuje')
  expect(html).toContain('href="/mojstri/m1"')
  expect(html).toContain('Ana &lt;b&gt;')
  expect(html).toContain('4.5')
  expect(html).toContain('Še brez ocen')
})

it('renders nothing without cards', () => expect(cards([])).toBe(''))

it('names the missing details once', () => {
  expect(missingDetails([
    { type: 'submit_inquiry', label: 'x' },
    { type: 'fill_slot', slot: 'urgency', label: 'Danes', value: 'today' },
    { type: 'fill_slot', slot: 'urgency', label: 'Ta teden', value: 'this_week' },
    { type: 'ask_more', label: 'Lokacija:', payload: { slot: 'location' } },
    { type: 'ask_more', label: 'Drugo:', payload: { text: 'Drugo:' } },
  ], 'sl')).toEqual(['nujnost', 'lokacija'])
})

it('the form starts with the values of the concierge and the exact category of the database', () => {
  const html = form({ initialQuery: 'elektrika', initialValues: { category: 'Vodovodna dela', location: 'Koper', description: 'Pušča cev' } })
  expect(html).toContain('data-selected="Vodovodna dela"')
  expect(html).toContain('data-option="Vodovodna dela"')
  expect(html).toContain('value="Koper"')
  expect(html).toContain('>Pušča cev</textarea>')
})

it('the form without the concierge is unchanged', () => {
  const html = form({ initialQuery: 'opis', initialStoritev: 'elektrika' })
  expect(html).toContain('data-selected="Elektrika &amp; pametni sistemi"')
  expect(html).toContain('>opis</textarea>')
  expect(html.match(/data-option/g)).toHaveLength(10)
})
