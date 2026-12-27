import { createHash } from 'crypto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: any) => children }))
jest.mock('@/components/navbar', () => ({ Navbar: () => null }))
jest.mock('@/components/footer', () => ({ Footer: () => null }))

import PrivacyPage from '@/app/privacy/page'
import { PRIVACY_POLICY } from '@/lib/privacy-policy'

const text = renderToStaticMarkup(createElement(PrivacyPage)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

// Inquiries store this version and hash. New text needs a new version, never only a new hash.
it('describes the published privacy policy', () => {
  expect(createHash('sha256').update(text).digest('hex')).toBe(PRIVACY_POLICY.hash)
})

it('carries the date printed on the page', () => {
  const [year, month, day] = PRIVACY_POLICY.version.split('-').map(Number)
  const printed = new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('sl-SI', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  expect(text).toContain(`Zadnja posodobitev: ${printed}`)
})
