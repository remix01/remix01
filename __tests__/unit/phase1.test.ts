import { readFileSync } from 'node:fs'
import Detail from '@/app/admin/povprasevanja/[id]/page'
import { useRealtimeSporocila } from '@/hooks/useRealtimeSporocila'

const mockDetail = jest.fn()
jest.mock('@/app/admin/actions', () => ({ getAdminPovprasevanjeDetail: (id: string) => mockDetail(id) }))
jest.mock('@/components/admin/PovprasevanjeEditForm', () => ({ PovprasevanjeEditForm: () => null }))
jest.mock('@/app/actions/notifications', () => ({ createMessageNotificationAction: async () => {} }))
jest.mock('@/lib/supabase/client', () => ({ createClient: () => mockClient }))
const mockCleanups: Function[] = []
const mockState = jest.fn()
jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useEffect: (run: Function) => mockCleanups.push(run()),
  useCallback: (fn: Function) => fn,
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [initial, mockState],
}))

const filters: string[] = []
const topics = new Set<string>()
let receive: Function
const query = {
  select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
  or: jest.fn().mockReturnThis(), update: jest.fn().mockReturnThis(),
  order: async () => ({ data: [] }), insert: jest.fn().mockResolvedValue({}),
  then: (resolve: Function) => resolve({ error: null }),
}
const mockClient = {
  from: () => query,
  removeChannel: jest.fn(),
  channel(topic: string) {
    return {
      on(_: string, config: { filter: string }, handler: Function) {
        filters.push(config.filter)
        if (topics.has(topic)) throw Error('cannot add postgres_changes callbacks after subscribe()')
        receive = handler
        return this
      },
      subscribe() { topics.add(topic); return this },
    }
  },
}
afterEach(() => {
  mockCleanups.splice(0).forEach(fn => fn?.())
  topics.clear()
  filters.length = 0
  jest.clearAllMocks()
})

test('detail resolves async params before lookup', async () => {
  mockDetail.mockResolvedValue({ id: 'q' })
  await Detail({ params: Promise.resolve({ id: 'q' }) } as unknown as Parameters<typeof Detail>[0])
  expect(mockDetail).toHaveBeenCalledWith('q')
})

test('public testimonials and public aggregate only', () => {
  const page = readFileSync('app/page.tsx', 'utf8')
  expect(page.match(/\.eq\('is_public', true\)/g)).toHaveLength(2)
  expect(page).not.toContain("rpc('get_ratings_summary')")
})

const openChat = () => Reflect.apply(useRealtimeSporocila, null, ['q', 'a', 'b'])
test('remount while unsubscribe is pending', () => {
  openChat()
  mockCleanups.splice(0).forEach(fn => fn?.())
  openChat()
  expect(topics.size).toBe(2)
  expect(mockClient.removeChannel).toHaveBeenCalledTimes(1)
})

test('same inquiry, different peer cannot change messages or read state', async () => {
  const chat = openChat()
  await new Promise(resolve => setImmediate(resolve))
  expect(query.or).toHaveBeenCalledWith('and(sender_id.eq.a,receiver_id.eq.b),and(sender_id.eq.b,receiver_id.eq.a)')
  expect(query.eq).toHaveBeenCalledWith('sender_id', 'b')
  mockState.mockClear()
  query.update.mockClear()
  const msg = { id: '1', povprasevanje_id: 'q', sender_id: 'c', receiver_id: 'a' }
  receive({ new: msg })
  expect(mockState).not.toHaveBeenCalled()
  expect(query.update).not.toHaveBeenCalled()
  expect(await chat.sendMessage('test', 'c')).toBe(false)
  expect(await chat.sendMessage('test', 'b')).toBe(true)
  receive({ new: { ...msg, sender_id: 'b' } })
  expect(query.update).toHaveBeenCalledTimes(1)
})

test('inbox uses Realtime equality filters in both directions', () => {
  const { useConversations } = require('@/components/messages/ConversationList')
  useConversations('a')
  expect(filters).toEqual(['sender_id=eq.a', 'receiver_id=eq.a'])
})

test('private review affects neither the rendered comments nor the public mean', async () => {
  const reviews = Array.from({ length: 11 }, (_, i) => ({
    id: String(i), rating: i < 9 ? 4 : 5, is_public: i < 10, comment: i === 10 ? 'private' : 'public',
  }))
  const from = (table: string) => {
    let rows = table === 'ocene' ? reviews : []
    return {
      select() { return this }, not() { return this }, order() { return this }, limit() { return this },
      eq(key: keyof typeof reviews[number], value: unknown) {
        rows = rows.filter(row => row[key] === value)
        return this
      },
      then(resolve: Function) { resolve({ data: rows, count: rows.length, error: null }) },
    }
  }
  jest.doMock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from } }))
  jest.doMock('@/lib/dal/categories', () => ({ getActiveCategoriesPublic: async () => [] }))
  for (const component of ['navbar', 'footer', 'home/HeroSection', 'home/HowItWorksTabs',
    'home/LiveActivityTicker', 'home/CategoryCityGrid', 'home/Testimonials', 'home/FinalCTA',
    'home/AIConciergeLazy', 'home/PortalOverviewSection', 'home/AdvancedFeaturesSection']) {
    jest.doMock('@/components/' + component, () => new Proxy({}, { get: () => () => null }))
  }
  const page = await require('@/app/page').default()
  const main = page.props.children.find((child: any) => child.type === 'main')
  const props = main.props.children.map((child: any) => child.props)
  expect(props.find((p: any) => p.stats).stats).toMatchObject({ rating: 4.1, reviews: 10 })
  expect(props.find((p: any) => p.testimonials).testimonials).toEqual([expect.objectContaining({ comment: 'public' })])
})
