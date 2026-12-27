/** Renders the real form page; there is no DOM in this test setup, so its state is supplied from here. */
const mockNames = [
  'step', 'loading', 'error', 'user', 'categories', 'selectedCategory', 'customCategoryName', 'title', 'description',
  'urgency', 'locationCity', 'locationNotes', 'preferredDateFrom', 'preferredDateTo', 'budgetUndetermined', 'budgetMin',
  'budgetMax', 'pricingEstimate', 'attachmentUrls', 'uploadError',
]
let mockState: Record<string, any> = {}
let mockCall = 0
let mockEffects: Array<() => unknown> = []
const mockLinks: any[] = []
const mockGetUser = jest.fn()

jest.mock('react', () => {
  const react = jest.requireActual('react')
  return {
    ...react,
    // The page renders before its children, so the first calls are its own.
    useState: (initial: unknown) => {
      const name = mockNames[mockCall++]
      if (!name) return react.useState(initial)
      if (!(name in mockState)) mockState[name] = initial
      return [mockState[name], (next: any) => { mockState[name] = typeof next === 'function' ? next(mockState[name]) : next }]
    },
    useEffect: (effect: () => unknown) => { mockEffects.push(effect) },
  }
})
jest.mock('next/link', () => ({
  __esModule: true,
  default: (props: any) => { mockLinks.push(props); return require('react').createElement('a', { href: props.href }, props.children) },
}))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }), useSearchParams: () => new URLSearchParams() }))
jest.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: { getUser: mockGetUser },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { location_city: 'Celje' } }) }) }) }),
  }),
}))
jest.mock('@/lib/dal/categories', () => ({ getActiveCategoriesPublic: async () => [] }))
jest.mock('@/lib/storage', () => ({}))
jest.mock('@/components/file-upload-zone', () => ({ FileUploadZone: () => null }))
jest.mock('@/components/agent/TaskDescriptionAssistant', () => ({ TaskDescriptionAssistant: () => 'AI asistent za opis dela' }))
jest.mock('@/components/agent/VideoDiagnosisAssistant', () => ({ VideoDiagnosisAssistant: () => 'Analiziraj s AI' }))
jest.mock('@/components/agents/AgentDialog', () => ({ AgentDialog: () => 'Pomoč pri opisu' }))
jest.mock('@/components/customer/AIConversationalForm', () => ({ AIConversationalForm: () => 'AI čarovnik' }))

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Page from '@/app/(public)/novo-povprasevanje/page'
import { charactersLabel } from '@/lib/characters-label'

const render = (state: Record<string, unknown> = {}) => {
  mockState = { step: 2, ...state }
  mockCall = 0
  mockEffects = []
  mockLinks.length = 0
  return renderToStaticMarkup(createElement(Page))
}
const helpers = ['AI čarovnik', 'Analiziraj s AI', 'Pomoč pri opisu', 'AI asistent za opis dela']
const store = new Map<string, string>()

beforeEach(() => {
  store.clear()
  ;(globalThis as any).sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
})
afterAll(() => { delete (globalThis as any).sessionStorage })

describe('AI help with the description', () => {
  it('is replaced for a guest by one line with a link to sign-in', () => {
    const html = render()
    for (const text of helpers) expect(html).not.toContain(text)
    expect(html.replace(/<[^>]+>/g, '')).toContain('Za pomoč AI pri opisu se prijavite')
    expect(html).toContain('<a href="/prijava?redirectTo=/novo-povprasevanje">se prijavite</a>')
  })

  it('stays for a signed-in customer', () => {
    const html = render({ user: { id: 'u1' } })
    for (const text of helpers) expect(html).toContain(text)
    expect(html).not.toContain('se prijavite')
  })
})

describe('description counter', () => {
  it.each([
    ['', 'Še 20 znakov do minimuma'],
    ['TEST', 'Še 16 znakov do minimuma'],
    ['x'.repeat(17), 'Še 3 znaki do minimuma'],
    ['x'.repeat(19), 'Še 1 znak do minimuma'],
    ['x'.repeat(20), '✓ 20 znakov'],
  ])('for %j says %s', (description, text) => {
    expect(render({ description })).toContain(text)
  })

  it('leaves the minimum at 20', () => {
    const next = (description: string) => render({ title: 'TEST', description }).match(/<button[^>]*>Naprej/)![0]
    expect(next('x'.repeat(19))).toContain('disabled=""')
    expect(next('x'.repeat(20))).not.toContain('disabled=""')
  })

  it('uses the right Slovenian form', () => {
    expect([1, 2, 3, 4, 5, 11, 100, 101, 102].map(charactersLabel)).toEqual([
      '1 znak', '2 znaka', '3 znaki', '4 znaki', '5 znakov', '11 znakov', '100 znakov', '101 znak', '102 znaka',
    ])
  })
})

describe('signing in on the way', () => {
  const filled = { title: 'Pipa', description: 'Pušča', locationCity: 'Kranj', attachmentUrls: ['a.png'], selectedCategory: { id: 'c1', name: 'Vodovodna dela' } }
  const comeBack = async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } })
    render({ step: 1 })
    mockEffects[0]()
    await new Promise((r) => setTimeout(r, 10))
  }

  it('from the AI line brings the customer back to the description with everything kept', async () => {
    render(filled)
    mockLinks[0].onClick()
    await comeBack()
    expect(mockState).toMatchObject({ step: 2, ...filled })
  })

  it('at submit still brings the customer back to the last step', async () => {
    store.set('novo-povprasevanje-draft', JSON.stringify({ step: 4, ...filled }))
    await comeBack()
    expect(mockState).toMatchObject({ step: 4, ...filled })
  })

  it('accepts a draft saved before this version', async () => {
    store.set('novo-povprasevanje-draft', JSON.stringify(filled))
    await comeBack()
    expect(mockState.step).toBe(4)
  })
})
