import fs from 'fs'
import path from 'path'

import {
  clearAnalyticsStorage,
  followAnalyticsConsent,
  getAnalyticsConsent,
  onAnalyticsConsent,
  onOpenCookieSettings,
  openCookieSettings,
  saveAnalyticsConsent,
} from '@/lib/analytics-consent'

const g = global as unknown as { window?: EventTarget; document?: { cookie: string } }
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

describe('analytics consent', () => {
  let jar: string

  beforeEach(() => {
    jar = ''
    g.window = new EventTarget()
    g.document = Object.defineProperty({} as { cookie: string }, 'cookie', {
      get: () => jar,
      set: (value: string) => { jar = value.split(';')[0] },
    })
  })

  afterEach(() => {
    delete g.window
    delete g.document
  })

  it('starts nothing before the visitor answers', () => {
    const start = jest.fn()
    onAnalyticsConsent(start)
    expect(getAnalyticsConsent()).toBeNull()
    expect(start).not.toHaveBeenCalled()
  })

  it('starts once when the visitor accepts', () => {
    const start = jest.fn()
    onAnalyticsConsent(start)
    saveAnalyticsConsent('accepted')
    saveAnalyticsConsent('accepted')
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('starts nothing when the visitor declines, now or on a later visit', () => {
    const start = jest.fn()
    onAnalyticsConsent(start)
    saveAnalyticsConsent('declined')
    onAnalyticsConsent(start)
    expect(start).not.toHaveBeenCalled()
  })

  it('starts at once for a visitor who accepted before', () => {
    jar = 'x=1; liftgo-cookie-consent=accepted'
    const start = jest.fn()
    onAnalyticsConsent(start)
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('ignores an unknown cookie value', () => {
    jar = 'liftgo-cookie-consent=yes'
    expect(getAnalyticsConsent()).toBeNull()
  })

  it('stops waiting when cancelled', () => {
    const start = jest.fn()
    onAnalyticsConsent(start)()
    saveAnalyticsConsent('accepted')
    expect(start).not.toHaveBeenCalled()
  })

  it('reports the current answer and every later change', () => {
    const seen: boolean[] = []
    const stop = followAnalyticsConsent((allowed) => seen.push(allowed))
    saveAnalyticsConsent('accepted')
    saveAnalyticsConsent('declined')
    stop()
    saveAnalyticsConsent('accepted')
    expect(seen).toEqual([false, true, false])
  })

  it('reopens the banner on request', () => {
    const open = jest.fn()
    const stop = onOpenCookieSettings(open)
    openCookieSettings()
    stop()
    openCookieSettings()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('clears analytics identifiers and keeps everything else', () => {
    const store = (items: Record<string, string>) =>
      Object.defineProperty({ ...items }, 'removeItem', {
        value(this: Record<string, string>, key: string) { delete this[key] },
      })
    const local = store({ ph_abc_posthog: '1', concierge: '2' })
    const session = store({ sentryReplaySession: '1', ph_abc_window: '2', draft: '3' })
    Object.assign(g.window!, {
      localStorage: local, sessionStorage: session, location: { hostname: 'www.liftgo.net' },
    })
    const written: string[] = []
    g.document = Object.defineProperty({} as { cookie: string }, 'cookie', {
      get: () => '_ga=1; _ga_T0=2; ph_abc_posthog=3; _gallery=4; liftgo-cookie-consent=declined',
      set: (value: string) => { written.push(value) },
    })

    clearAnalyticsStorage()

    expect(Object.keys(local)).toEqual(['concierge'])
    expect(Object.keys(session)).toEqual(['draft'])
    expect(new Set(written.map((row) => row.split('=')[0]))).toEqual(new Set(['_ga', '_ga_T0', 'ph_abc_posthog']))
    expect(written).toContain('_ga=; path=/; max-age=0; domain=liftgo.net')
  })

  it('keeps session replay out of the initial Sentry setup', () => {
    const source = read('instrumentation-client.ts')
    const init = source.slice(source.indexOf('Sentry.init('), source.indexOf('\n});'))
    expect(init).not.toContain('replayIntegration')
    expect(source.split('replayIntegration(').length).toBe(2)
    expect(source).toMatch(/else if \(!replay\) Sentry\.addIntegration\(Sentry\.replayIntegration\(\)\)/)
  })

  it('loads Vercel statistics only through the component that waits for consent', () => {
    expect(read('app/layout.tsx')).not.toMatch(/@vercel\/(analytics|speed-insights)/)
    const source = read('components/vercel-insights.tsx')
    expect(source).toContain('if (!allowed) return null')
    expect(source.match(/beforeSend=\{onlyWithConsent\}/g)).toHaveLength(2)
  })
})
