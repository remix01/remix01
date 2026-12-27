import { createClient } from '@supabase/supabase-js'
import { subscribeToConversations } from '@/lib/messages/subscribe'

// Stands in for the network connection
class NoSocket { readyState = 0; close() {} send() {} }

it('lets one page subscribe twice, as the messages pages do', () => {
  const supabase = createClient('http://localhost:1', 'key', { realtime: { transport: NoSocket as any } })
  const stop = [1, 2].map(() => subscribeToConversations(supabase, 'user-1', () => {}))
  expect(supabase.getChannels()).toHaveLength(2)
  stop.forEach((unsubscribe) => unsubscribe())
  supabase.realtime.disconnect()
})

it('uses filters realtime accepts: column=eq.value', () => {
  const filters: string[] = []
  const channel: any = { on: (_: string, options: any) => { filters.push(options.filter); return channel }, subscribe: () => channel }
  subscribeToConversations({ channel: () => channel } as any, 'user-1', () => {})
  expect(filters).toEqual(['sender_id=eq.user-1', 'receiver_id=eq.user-1', 'receiver_id=eq.user-1'])
})
