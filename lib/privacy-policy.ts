/**
 * The published privacy policy (app/privacy/page.tsx), stored with every guest inquiry. The hash is
 * SHA-256 of its visible text. A test fails when the text changes; then set the date and the hash.
 */
export const PRIVACY_POLICY = {
  version: '2026-12-27',
  hash: '97c21df740c366c35f6dfb8dd3c40be0f14e1b4c02cd919e8ca3aba88a0741a4',
} as const
