import type { SupabaseClient } from '@supabase/supabase-js'

let subscriptions = 0

/**
 * Calls back when a message to or from the user arrives or is read. Returns the unsubscribe
 * function. Every call gets its own channel: pages show the conversation list twice (phone and
 * desktop), and a second subscription under the same name throws and takes the whole page down.
 */
export function subscribeToConversations(supabase: SupabaseClient<any>, userId: string, onChange: () => void): () => void {
  const messages = { schema: 'public', table: 'sporocila' }
  const channel = supabase
    .channel(`sporocila_${userId}_${++subscriptions}`)
    .on('postgres_changes', { ...messages, event: 'INSERT', filter: `sender_id=eq.${userId}` }, onChange)
    .on('postgres_changes', { ...messages, event: 'INSERT', filter: `receiver_id=eq.${userId}` }, onChange)
    .on('postgres_changes', { ...messages, event: 'UPDATE', filter: `receiver_id=eq.${userId}` }, onChange)
    .subscribe()

  return () => {
    void supabase.removeChannel(channel)
  }
}
