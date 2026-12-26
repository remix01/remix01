import { z } from 'zod'
import { SUPPORTED_CONCIERGE_LANGUAGES, type ConciergeLanguage } from '@/lib/ai/concierge-types'
import { CONCIERGE_SLOTS } from '@/lib/ai/structured-output'

export const CONCIERGE_MESSAGE_MAX = 2000

export const conciergeBodySchema = z.object({
  // Either a message or a slot.
  message: z.string().trim().min(1, 'Sporočilo je obvezno').max(CONCIERGE_MESSAGE_MAX, 'Sporočilo je predolgo').optional(),
  // A tapped chip. The value is saved as it is, so no model is asked.
  slot: z.object({ name: z.enum(CONCIERGE_SLOTS), value: z.string().trim().min(1).max(400) }).optional(),
  language: z.enum(SUPPORTED_CONCIERGE_LANGUAGES as [ConciergeLanguage, ...ConciergeLanguage[]]).optional(),
  // Accepted for compatibility with /api/ai/concierge; pictures are not read yet.
  imageUrl: z.string().optional(),
})

export const notificationsListQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
})

export const deviceRegisterBodySchema = z.object({
  token: z.string().min(1, 'Token je obvezen'),
  platform: z.enum(['ios', 'android', 'web'], {
    errorMap: () => ({ message: 'Platforma mora biti ios, android ali web' }),
  }),
  appVersion: z.string().optional(),
  deviceName: z.string().optional(),
})

export const analyticsEventSchema = z.object({
  name: z.string(),
  properties: z.record(z.any()).optional(),
  sessionId: z.string(),
  timestamp: z.string().optional(),
})

export const analyticsTrackBodySchema = z.object({
  events: z.array(analyticsEventSchema).max(50, 'Maximum 50 events per batch'),
})

export const schedulingConfirmBodySchema = z.object({
  ponudbaId: z.string().min(1),
  scheduledStart: z.string().min(1),
  scheduledEnd: z.string().min(1),
})
