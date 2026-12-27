/**
 * The published privacy policy (app/privacy/page.tsx), stored with every guest inquiry. The hash is
 * SHA-256 of its visible text. A test fails when the text changes; then set the date and the hash.
 */
export const PRIVACY_POLICY = {
  version: '2026-12-27',
  hash: '3bfb2414d44ad4fde03be0864ad002b323e8db7a15f970cc7c2b5079651cd886',
} as const
