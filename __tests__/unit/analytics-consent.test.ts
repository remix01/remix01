import fs from 'fs'
import path from 'path'

import {
  getAnalyticsConsent,
  onAnalyticsConsent,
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

  it('keeps session replay out of the initial Sentry setup', () => {
    const source = read('instrumentation-client.ts')
    const init = source.slice(source.indexOf('Sentry.init('), source.indexOf('\n});'))
    expect(init).not.toContain('replayIntegration')
    expect(source).toContain('onAnalyticsConsent(() => Sentry.addIntegration(Sentry.replayIntegration()))')
  })
})
