/**
 * The published privacy policy (app/privacy/page.tsx), stored with every guest inquiry. The hash is
 * SHA-256 of its visible text. A test fails when the text changes; then set the date and the hash.
 */
export const PRIVACY_POLICY = {
  version: '2026-12-27',
  hash: '2116168a699cb322699f62b9888b299e2d44aa2a8310143b7e6be6514a8fc122',
} as const
