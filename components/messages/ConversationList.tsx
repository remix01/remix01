'use client'

import { useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Badge } from '@/components/ui/badge'
import { MessageCircle } from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'
import { sl } from 'date-fns/locale'

interface Conversation {
  povprasevanje_id: string
  povprasevanje_title: string
  other_user_id: string
  other_user_name: string
  last_message: string
  last_message_time: string
  unread_count: number
  sender_id: string
}

export function useConversations(currentUserId: string) {
  const [failed, setFailed] = useState(false)
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [loading, setLoading] = useState(true)
  const supabaseRef = useRef(createClient())
  const reloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const client = supabaseRef.current
    let active = true
    let revision = 0
    const loadConversations = async () => {
      const request = ++revision
      try {
        // Query grouped conversations with unread count
        const { data, error } = await supabaseRef.current
          .from('sporocila')
          .select(
            `
            id,
            povprasevanje_id,
            povprasevanja!inner(title),
            sender_id,
            receiver_id,
            message,
            is_read,
            created_at
          `
          )
          .or(`sender_id.eq.${currentUserId},receiver_id.eq.${currentUserId}`)
          .order('created_at', { ascending: false })

        if (error) throw error

        // Group by inquiry and peer and get latest message + unread count
        const convMap = new Map<string, any>()

        data?.forEach((msg: any) => {
          const otherId = msg.sender_id === currentUserId ? msg.receiver_id : msg.sender_id

          const key = `${msg.povprasevanje_id}:${otherId}`
          if (!convMap.has(key)) {
            convMap.set(key, {
              povprasevanje_id: msg.povprasevanje_id,
              povprasevanje_title: (msg.povprasevanja as any)?.title || 'Povpraševanje',
              other_user_id: otherId,
              other_user_name: '',
              last_message: msg.message,
              last_message_time: msg.created_at,
              unread_count: 0,
              sender_id: msg.sender_id,
            })
          }

          if (msg.receiver_id === currentUserId && !msg.is_read) {
            convMap.get(key).unread_count += 1
          }
        })

        // sporocila references auth.users, so profiles cannot be embedded in the query
        const otherUserIds = [
          ...new Set(Array.from(convMap.values(), (conv) => conv.other_user_id).filter(Boolean)),
        ]
        if (otherUserIds.length > 0) {
          const { data: profiles, error: profilesError } = await supabaseRef.current
            .from('profiles')
            .select('id, full_name')
            .in('id', otherUserIds)

          if (profilesError) {
            console.error('Error loading conversation names:', profilesError)
          }

          const names = new Map((profiles ?? []).map((p: any) => [p.id, p.full_name]))
          convMap.forEach((conv) => {
            conv.other_user_name = names.get(conv.other_user_id) || 'Uporabnik'
          })
        }

        // Sort by last message time, newest first
        const sortedConversations = Array.from(convMap.values()).sort(
          (a, b) => new Date(b.last_message_time).getTime() - new Date(a.last_message_time).getTime()
        )

        if (!active || request !== revision) return
        setFailed(false)
        setConversations(sortedConversations)
      } catch (error) {
        if (active && request === revision) setFailed(true)
        console.error('Error loading conversations:', error)
      } finally {
        if (active && request === revision) setLoading(false)
      }
    }

    loadConversations()

    const scheduleReload = () => {
      if (!active || reloadTimeoutRef.current) return

      reloadTimeoutRef.current = setTimeout(() => {
        reloadTimeoutRef.current = null
        loadConversations()
      }, 250)
    }

    // Subscribe to new messages and changes
    const channel = client
      .channel(`inbox:${currentUserId}:${crypto.randomUUID()}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'sporocila',
          filter: `sender_id=eq.${currentUserId}`,
        },
        () => {
          scheduleReload()
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'sporocila',
          filter: `receiver_id=eq.${currentUserId}`,
        },
        () => {
          scheduleReload()
        }
      )
      .subscribe((status, error) => {
        if (!active) return
        if (status === 'SUBSCRIBED') scheduleReload()
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.error('[sporocila] Inbox subscription failed', error ?? status)
          setFailed(true)
        }
      })

    return () => {
      active = false
      if (reloadTimeoutRef.current) {
        clearTimeout(reloadTimeoutRef.current)
        reloadTimeoutRef.current = null
      }
      void client.removeChannel(channel)
    }
  }, [currentUserId])

  return { conversations, loading, failed }
}

interface ConversationListProps {
  list: ReturnType<typeof useConversations>
  selectedReceiver: string | null
  selectedConversation: string | null
  onSelectConversation: (povprasevanjeId: string, receiverId: string) => void
}

export function ConversationList({
  list: { conversations, loading, failed },
  selectedReceiver,
  selectedConversation,
  onSelectConversation,
}: ConversationListProps) {
  if (failed) return <p role="alert">Pogovorov ni bilo mogoče naložiti.</p>
  if (loading) {
    return (
      <div className="flex items-center justify-center h-full bg-white rounded-lg border">
        <p className="text-slate-500">Nalagam pogovore...</p>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-lg border overflow-y-auto h-full flex flex-col">
      <div className="p-4 border-b sticky top-0 bg-white">
        <h2 className="font-semibold text-slate-900">Pogovori</h2>
      </div>

      {conversations.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center text-slate-500">
            <MessageCircle className="w-12 h-12 mx-auto mb-2 opacity-30" />
            <p>Ni pogovorov</p>
          </div>
        </div>
      ) : (
        <div className="divide-y overflow-y-auto flex-1">
          {conversations.map((conv) => (
            <button
              key={`${conv.povprasevanje_id}:${conv.other_user_id}`}
              onClick={() => onSelectConversation(conv.povprasevanje_id, conv.other_user_id)}
              className={`w-full text-left p-4 transition-colors hover:bg-slate-50 border-l-4 ${
                selectedConversation === conv.povprasevanje_id && selectedReceiver === conv.other_user_id
                  ? 'bg-blue-50 border-l-[#0F3460]'
                  : 'border-l-transparent'
              }`}
            >
              <div className="flex items-start justify-between gap-2 mb-1">
                <p className="font-medium text-slate-900 truncate">{conv.other_user_name}</p>
                {conv.unread_count > 0 && (
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <div className="w-2.5 h-2.5 rounded-full bg-red-500"></div>
                    <Badge className="bg-red-500 text-white text-xs">
                      {conv.unread_count > 9 ? '9+' : conv.unread_count}
                    </Badge>
                  </div>
                )}
              </div>
              <p className="text-xs text-slate-500 mb-1">{conv.povprasevanje_title}</p>
              <p className="text-sm text-slate-600 line-clamp-1 mb-1">
                {conv.last_message && conv.last_message.length > 50
                  ? `${conv.last_message.substring(0, 50)}...`
                  : conv.last_message}
              </p>
              <p className="text-xs text-slate-400">
                {formatDistanceToNow(new Date(conv.last_message_time), {
                  addSuffix: true,
                  locale: sl,
                })}
              </p>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
