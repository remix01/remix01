/**
 * The published privacy policy (app/privacy/page.tsx), stored with every guest inquiry. The hash is
 * SHA-256 of its visible text. A test fails when the text changes; then set the date and the hash.
 */
export const PRIVACY_POLICY = {
  version: '2027-01-01',
  hash: 'ce6cb2a4870a2bd1398076fc2588b3e043ff20472c7c5b99fc50cc09979b1c80',
} as const
