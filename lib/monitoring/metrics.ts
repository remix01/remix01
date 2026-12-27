/**
 * Metrics — Health snapshot for admin dashboard
 * 
 * Provides real-time system health metrics for monitoring.
 */

import { createAdminClient } from '@/lib/supabase/server'
import { deliveryLog } from '@/lib/notifications/delivery-log'

export const metrics = {
  async getSnapshot() {
    const supabase: any = createAdminClient()
    const now = new Date()
    const h1ago = new Date(now.getTime() - 60 * 60_000).toISOString()
    const h24ago = new Date(now.getTime() - 24 * 60 * 60_000).toISOString()

    const [
      outboxPending,
      dlqUnresolved,
      sagasRunning,
      sagasFailed,
      alertsOpen,
      eventsLast1h,
      eventsLast24h,
    ] = await Promise.all([
      supabase
        .from('event_outbox')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'pending'),
      supabase
        .from('event_dlq')
        .select('*', { count: 'exact', head: true })
        .eq('resolved', false),
      supabase
        .from('saga_instances')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'running'),
      supabase
        .from('saga_instances')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'failed'),
      supabase
        .from('alert_log')
        .select('*', { count: 'exact', head: true })
        .eq('resolved', false),
      supabase
        .from('event_log')
        .select('*', { count: 'exact', head: true })
        .gte('emitted_at', h1ago),
      supabase
        .from('event_log')
        .select('*', { count: 'exact', head: true })
        .gte('emitted_at', h24ago),
    ])

    for(const result of [outboxPending,dlqUnresolved,sagasRunning,sagasFailed,alertsOpen,eventsLast1h,eventsLast24h])if(result.error)throw result.error

    // Conversion funnel (24h)
    const funnelCounts: Record<string, number> = {}
    for (const ev of ['task_created', 'task_matched', 'task_accepted', 'task_completed']) {
      const { count, error } = await supabase
        .from('analytics_events')
        .select('*', { count: 'exact', head: true })
        .eq('event', ev)
        .gte('created_at', h24ago)
      if(error)throw error
      funnelCounts[ev] = count ?? 0
    }

    // Notification delivery stats (parallel with rest)
    const notificationStats = await deliveryLog.getStats(24)

    // Unread in-app notifications last 1h (user-visible pending)
    const { count: unreadNotifs1h, error: unreadError } = await supabase
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('read', false)
      .gte('created_at', h1ago)

    if(unreadError)throw unreadError

    // Overall status determination
    const status =
      (dlqUnresolved.count ?? 0) >= 10 || (sagasFailed.count ?? 0) > 0
        ? 'critical'
        : (dlqUnresolved.count ?? 0) >= 3 || (alertsOpen.count ?? 0) > 0 || notificationStats.retryExhausted >= 5
          ? 'degraded'
          : 'healthy'

    return {
      status,
      timestamp: now.toISOString(),
      eventBus: {
        outboxPending: outboxPending.count ?? 0,
        dlqUnresolved: dlqUnresolved.count ?? 0,
        eventsLast1h: eventsLast1h.count ?? 0,
        eventsLast24h: eventsLast24h.count ?? 0,
      },
      notifications: {
        unreadLast1h:    unreadNotifs1h ?? 0,
        delivered24h:    notificationStats.success,
        failed24h:       notificationStats.failed,
        retryExhausted:  notificationStats.retryExhausted,
      },
      sagas: {
        running: sagasRunning.count ?? 0,
        failed: sagasFailed.count ?? 0,
      },
      alerts: {
        open: alertsOpen.count ?? 0,
      },
      funnel24h: {
        created: funnelCounts.task_created ?? 0,
        matched: funnelCounts.task_matched ?? 0,
        accepted: funnelCounts.task_accepted ?? 0,
        completed: funnelCounts.task_completed ?? 0,
        matchRate:
          funnelCounts.task_created > 0
            ? +(funnelCounts.task_matched / funnelCounts.task_created).toFixed(2)
            : 0,
        acceptRate:
          funnelCounts.task_matched > 0
            ? +(funnelCounts.task_accepted / funnelCounts.task_matched).toFixed(2)
            : 0,
      },
    }
  },
}
