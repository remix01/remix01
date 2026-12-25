/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

const mockDispatch = jest.fn()
const mockDlq = jest.fn()
let mockDb: ReturnType<typeof fakeSupabase>
jest.mock('@/lib/supabase/server', () => ({ createAdminClient: () => mockDb.client }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { dispatchHandlers: (...a: unknown[]) => mockDispatch(...a) } }))
jest.mock('@/lib/events/deadLetterQueue', () => ({ deadLetterQueue: { send: (...a: unknown[]) => mockDlq(...a) } }))

import { outbox } from '@/lib/events/outbox'

const past = '2020-01-01T00:00:00.000Z'
const event = (over = {}) => {
  mockDb = fakeSupabase({ event_outbox: [{ id: 'e1', event_name: 'x', payload: {}, status: 'pending', attempt_count: 0, next_attempt_at: past, ...over }] })
  return mockDb.tables.event_outbox[0]
}
beforeEach(() => { jest.resetAllMocks(); jest.spyOn(console, 'log').mockImplementation(() => {}) })

it('handles an event once when two runs overlap', async () => {
  const row = event()
  await Promise.all([outbox.processPendingBatch(), outbox.processPendingBatch()])
  expect(mockDispatch).toHaveBeenCalledTimes(1)
  expect(row.status).toBe('done')
})

it('picks up an event whose run died, but not one still being handled', async () => {
  event({ status: 'processing', attempt_count: 1 })
  await outbox.processPendingBatch()
  expect(mockDispatch).toHaveBeenCalledTimes(1)
  event({ status: 'processing', attempt_count: 1, next_attempt_at: new Date(Date.now() + 60_000).toISOString() })
  await outbox.processPendingBatch()
  expect(mockDispatch).toHaveBeenCalledTimes(1)
})

it('sends an event to the dead letter queue once, after three attempts', async () => {
  const row = event()
  mockDispatch.mockRejectedValue(new Error('down'))
  for (let i = 0; i < 5; i++) {
    row.next_attempt_at = past
    await outbox.processPendingBatch()
  }
  expect(mockDispatch).toHaveBeenCalledTimes(3)
  expect(mockDlq).toHaveBeenCalledTimes(1)
})

it('does not hide that an event was not saved', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockDb = { client: { from: () => ({ insert: async () => ({ error: { message: 'down' } }) }) } } as any
  await expect(outbox.publish('payment.released', {} as any)).rejects.toThrow('down')
})

it('tells the outbox when a subscriber failed, after running the others', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  const { eventBus } = jest.requireActual('@/lib/events/eventBus')
  const other = jest.fn(async () => {})
  eventBus.on('task.created', async () => { throw new Error('boom') })
  eventBus.on('task.created', other)
  await expect(eventBus.dispatchHandlers('task.created', {})).rejects.toThrow('boom')
  expect(other).toHaveBeenCalled()
})

it('moves an event to the dead letter queue once when its last attempt never finished', async () => {
  const row = event({ status: 'processing', attempt_count: 3 })
  await outbox.processPendingBatch()
  await outbox.processPendingBatch()
  expect(row.status).toBe('failed')
  expect(mockDispatch).not.toHaveBeenCalled()
  expect(mockDlq).toHaveBeenCalledTimes(1)
})
