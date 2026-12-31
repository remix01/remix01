/**
 * The published privacy policy (app/privacy/page.tsx), stored with every guest inquiry. The hash is
 * SHA-256 of its visible text. A test fails when the text changes; then set the date and the hash.
 */
export const PRIVACY_POLICY = {
  version: '2026-12-31',
  hash: '965be67702b39a7b8908a69e9df33a293b67d24fbb2c86515e024b186a08daef',
} as const
