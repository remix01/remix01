/**
 * The published privacy policy (app/privacy/page.tsx), stored with every guest inquiry. The hash is
 * SHA-256 of its visible text. A test fails when the text changes; then set the date and the hash.
 */
export const PRIVACY_POLICY = {
  version: '2026-02-15',
  hash: '07edc6619f423c8316f7658b736bbd0c083cc5653ee39d1467b14a66eeb6b06d',
} as const
