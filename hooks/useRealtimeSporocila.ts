'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { createMessageNotificationAction } from '@/app/actions/notifications'

interface Message {
  id: string
  povprasevanje_id: string
  sender_id: string
  receiver_id: string
  message: string
  is_read: boolean | null
  read_at: string | null
  created_at: string | null
}

export function useMessagingUser(login: string) {
  const router = useRouter()
  const [user, setUser] = useState<{ id: string } | null>(null)
  useEffect(() => {
    const { auth } = createClient()
    let active = true
    let changed = false
    const { data } = auth.onAuthStateChange((event, session) => {
      if (!active || event === 'INITIAL_SESSION') return
      changed = true
      setUser(session?.user ?? null)
      if (!session) router.replace(login)
    })
    void auth.getUser().then(({ data }) => {
      if (!active || changed) return
      setUser(data.user)
      if (!data.user) router.replace(login)
    })
    return () => {
      active = false
      data.subscription.unsubscribe()
    }
  }, [router, login])
  return user
}

export function useRealtimeSporocila(povprasevanjeId: string, currentUserId: string, peer: string) {
  const key = povprasevanjeId && currentUserId && peer ? `${povprasevanjeId}:${currentUserId}:${peer}` : ''
  const [thread, setThread] = useState(key)
  const [sporocila, setSporocila] = useState<Message[]>([])
  const [isLoading, setIsLoading] = useState(Boolean(key))
  const [error, setError] = useState<string | null>(null)
  const supabaseRef = useRef(createClient())

  // Reset before rendering a different participant's history or draft.
  if (thread !== key) {
    setThread(key)
    setSporocila([])
    setError(null)
    setIsLoading(Boolean(key))
  }

  useEffect(() => {
    if (!povprasevanjeId || !currentUserId || !peer) return
    const client = supabaseRef.current
    let active = true
    const report = (err: unknown) => {
      if (!active) return
      console.error('[sporocila] read failed', err)
      setError('Sporočil ni bilo mogoče prebrati.')
    }

    const markRead = async (id?: string) => {
      let query = client.from('sporocila')
        .update({ is_read: true, read_at: new Date().toISOString() })
        .eq('povprasevanje_id', povprasevanjeId)
        .eq('sender_id', peer)
        .eq('receiver_id', currentUserId)
        .eq('is_read', false)
      if (id) query = query.eq('id', id)
      const { error } = await query
      if (error) throw error
    }

    const append = (rows: Message[]) => {
      setSporocila(prev => {
        const byId = new Map(prev.map(row => [row.id, row]))
        for (const row of rows) byId.set(row.id, row)
        return Array.from(byId.values()).sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
      })
    }

    const loadMessages = async () => {
      try {
        const { data, error } = await client.from('sporocila')
          .select('*')
          .eq('povprasevanje_id', povprasevanjeId)
          .or(`and(sender_id.eq.${currentUserId},receiver_id.eq.${peer}),and(sender_id.eq.${peer},receiver_id.eq.${currentUserId})`)
          .order('created_at', { ascending: true })
        if (!active) return
        if (error) throw error
        append(data)
        await markRead()
      } catch (err) {
        report(err)
      } finally {
        if (active) setIsLoading(false)
      }
    }

    const channel = client
      .channel(`chat:${povprasevanjeId}:${crypto.randomUUID()}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'sporocila',
        filter: `povprasevanje_id=eq.${povprasevanjeId}`,
      }, payload => {
        const row = payload.new as Message
        if (!active || row.povprasevanje_id !== povprasevanjeId) return
        const incoming = row.sender_id === peer && row.receiver_id === currentUserId
        if (!incoming && !(row.sender_id === currentUserId && row.receiver_id === peer)) return
        append([row])
        if (incoming) void markRead(row.id).catch(report)
      })
      .subscribe((status, err) => {
        if (!active) return
        if (status === 'SUBSCRIBED') void loadMessages()
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') report(err ?? status)
      })
    void loadMessages()
    return () => {
      active = false
      void client.removeChannel(channel)
    }
  }, [povprasevanjeId, currentUserId, peer])

  const sendMessage = useCallback(
    async (text: string, receiverId: string): Promise<boolean> => {
      if (!text.trim() || !receiverId || receiverId !== peer || !povprasevanjeId || !currentUserId) return false

      try {
        const { error: err } = await supabaseRef.current
          .from('sporocila')
          .insert({
            povprasevanje_id: povprasevanjeId,
            sender_id: currentUserId,
            receiver_id: receiverId,
            message: text.trim(),
            is_read: false,
          })

        if (err) throw err

        createMessageNotificationAction(receiverId, text.trim(), povprasevanjeId)
          .catch((e) => console.warn('Message sent but notification failed:', e))

        return true
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Napaka pri pošiljanju sporočila')
        return false
      }
    },
    [povprasevanjeId, currentUserId, peer]
  )

  return {
    sporocila: sporocila.filter(row => row.povprasevanje_id === povprasevanjeId && (
      (row.sender_id === peer && row.receiver_id === currentUserId) ||
      (row.sender_id === currentUserId && row.receiver_id === peer)
    )),
    sendMessage,
    isLoading,
    error,
  }
}
