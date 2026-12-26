import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ConciergeReplySchema } from '@/lib/ai/structured-output'
import {
  analyticsTrackBodySchema,
  conciergeBodySchema,
  deviceRegisterBodySchema,
  notificationsListQuerySchema,
  schedulingConfirmBodySchema,
} from '@/lib/api/schemas/v1'
import { zodToOpenApiSchema } from '@/lib/openapi/zodToOpenApi'

const conciergeReply = zodToOpenApiSchema(ConciergeReplySchema)
const errorBody = {
  type: 'object',
  properties: { code: { type: 'string' }, message: { type: 'string' } },
  required: ['code', 'message'],
}
const jsonBody = (properties: Record<string, unknown>) => ({
  'application/json': { schema: { type: 'object', properties, required: Object.keys(properties) } },
})

const document = {
  openapi: '3.1.0',
  info: {
    title: 'LiftGO API',
    version: '1.0.0',
    description: 'Generated from Zod schemas. Do not edit manually.',
  },
  paths: {
    '/api/v1/notifications': {
      get: {
        tags: ['Notifications'],
        summary: 'List notifications for current user',
        parameters: [
          {
            in: 'query',
            name: 'page',
            required: false,
            schema: zodToOpenApiSchema(notificationsListQuerySchema.shape.page),
          },
          {
            in: 'query',
            name: 'limit',
            required: false,
            schema: zodToOpenApiSchema(notificationsListQuerySchema.shape.limit),
          },
        ],
        responses: {
          200: { description: 'Notifications returned' },
          400: { description: 'Invalid query parameters' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/v1/notifications/{id}/read': {
      patch: {
        tags: ['Notifications'],
        summary: 'Mark single notification as read',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Notification marked as read' },
          401: { description: 'Unauthorized' },
          404: { description: 'Notification not found' },
        },
      },
    },
    '/api/v1/notifications/read-all': {
      patch: {
        tags: ['Notifications'],
        summary: 'Mark all notifications as read',
        responses: {
          200: { description: 'All notifications marked as read' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/v1/devices/register': {
      post: {
        tags: ['Devices'],
        summary: 'Register push device token',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: zodToOpenApiSchema(deviceRegisterBodySchema),
            },
          },
        },
        responses: {
          200: { description: 'Device registered' },
          400: { description: 'Validation error' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/v1/devices/{token}': {
      delete: {
        tags: ['Devices'],
        summary: 'Deactivate a device token',
        parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Device removed' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden' },
          404: { description: 'Device not found' },
        },
      },
    },
    '/api/v1/analytics/track': {
      post: {
        tags: ['Analytics'],
        summary: 'Track client analytics events',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: zodToOpenApiSchema(analyticsTrackBodySchema),
            },
          },
        },
        responses: {
          200: { description: 'Events tracked' },
          400: { description: 'Validation error' },
          500: { description: 'Server error' },
        },
      },
    },
    '/api/v1/concierge': {
      post: {
        tags: ['Concierge'],
        summary: 'Ask the AI concierge, signed in or as a guest',
        description: 'imageUrl is accepted but not read yet.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: zodToOpenApiSchema(conciergeBodySchema),
            },
          },
        },
        responses: {
          200: {
            description: 'Reply with the next steps',
            content: jsonBody({ ok: { type: 'boolean', const: true }, data: conciergeReply }),
          },
          400: {
            description: 'Validation error',
            content: jsonBody({ ok: { type: 'boolean', const: false }, error: errorBody }),
          },
          403: {
            description: 'The plan of the user does not include the assistant',
            content: jsonBody({ ok: { type: 'boolean', const: false }, error: errorBody }),
          },
          429: {
            description: 'Limit reached. data is a regular reply with the submit_inquiry action. Daily limits reset at midnight UTC.',
            content: jsonBody({ ok: { type: 'boolean', const: false }, error: errorBody, data: conciergeReply }),
          },
        },
      },
    },
    '/api/agent/scheduling/confirm': {
      post: {
        tags: ['Agent Scheduling'],
        summary: 'Confirm appointment scheduling slot',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: zodToOpenApiSchema(schedulingConfirmBodySchema),
            },
          },
        },
        responses: {
          200: { description: 'Appointment confirmed' },
          400: { description: 'Validation error' },
          401: { description: 'Unauthorized' },
        },
      },
    },
  },
}

const outputPath = resolve(process.cwd(), 'docs/openapi.json')
writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
console.log(`Generated OpenAPI spec at ${outputPath}`)
