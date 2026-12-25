'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { createClient } from '@/lib/supabase/client'

export interface Notification {
  id: string
  user_id: string
  type: string
  title: string
  body: string
  data: Record<string, any>
  read: boolean
  created_at: string
}

export function useNotifications() {
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [loading, setLoading] = useState(true)
  // Reads already reflected in unreadCount. Marking a notification as read is
  // reported twice (PATCH response and realtime UPDATE) but must count once.
  const countedReads = useRef(new Set<string>())

  const countRead = useCallback((notificationId: string) => {
    if (countedReads.current.has(notificationId)) return
    countedReads.current.add(notificationId)
    setUnreadCount(prev => Math.max(0, prev - 1))
  }, [])

  // Fetch notifications from API
  const fetchNotifications = useCallback(async () => {
    try {
      const response = await fetch('/api/v1/notifications?limit=10')
      if (!response.ok) throw new Error('Failed to fetch notifications')
      
      const result = await response.json()
      if (result.success) {
        setNotifications(result.data.notifications)
        for (const n of result.data.notifications as Notification[]) {
          if (n.read) countedReads.current.add(n.id)
        }
        setUnreadCount(result.data.unreadCount)
      }
    } catch (error) {
      console.error('[useNotifications] Fetch error:', error)
    } finally {
      setLoading(false)
    }
  }, [])

  // Mark notification as read
  const markRead = useCallback(async (notificationId: string) => {
    try {
      const response = await fetch(`/api/v1/notifications/${notificationId}/read`, {
        method: 'PATCH',
      })
      
      if (response.ok) {
        setNotifications(prev =>
          prev.map(n =>
            n.id === notificationId ? { ...n, read: true } : n
          )
        )
        countRead(notificationId)
      }
    } catch (error) {
      console.error('[useNotifications] Mark read error:', error)
    }
  }, [countRead])

  // Mark all notifications as read
  const markAllRead = useCallback(async () => {
    try {
      const response = await fetch('/api/v1/notifications/read-all', {
        method: 'PATCH',
      })
      
      if (response.ok) {
        setNotifications(prev =>
          prev.map(n => ({ ...n, read: true }))
        )
        setUnreadCount(0)
      }
    } catch (error) {
      console.error('[useNotifications] Mark all read error:', error)
    }
  }, [])

  // Subscribe to real-time updates
  useEffect(() => {
    const supabase = createClient()
    let mounted = true
    let channel: ReturnType<typeof supabase.channel> | null = null

    // Initial fetch
    fetchNotifications()

    // Set up real-time subscription
    const getUser = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      
      if (!user || !mounted) return

      // The browser client is a singleton and channel() returns the existing
      // channel for a known topic, so every mount needs its own topic: adding
      // callbacks to an already subscribed channel throws.
      channel = supabase
        .channel(`notifications:${user.id}:${Math.random().toString(36).slice(2)}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${user.id}`,
          },
          (payload: any) => {
            if (!mounted) return

            // Add new notification to the beginning of the list
            setNotifications(prev => [payload.new as Notification, ...prev].slice(0, 10))
            setUnreadCount(prev => prev + 1)
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${user.id}`,
          },
          (payload: any) => {
            if (!mounted) return

            // Update notification in the list
            setNotifications(prev =>
              prev.map(n =>
                n.id === payload.new.id ? (payload.new as Notification) : n
              )
            )
            
            // Recalculate unread count
            if ((payload.new as Notification).read) {
              countRead(payload.new.id)
            }
          }
        )
        .subscribe()
    }

    getUser().catch(error => {
      console.error('[useNotifications] Realtime error:', error)
    })

    return () => {
      mounted = false
      if (channel) supabase.removeChannel(channel)
    }
  }, [fetchNotifications, countRead])

  return {
    notifications,
    unreadCount,
    loading,
    markRead,
    markAllRead,
    refresh: fetchNotifications,
  }
}
