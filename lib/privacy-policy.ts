/**
 * The published privacy policy (app/privacy/page.tsx), stored with every guest inquiry. The hash is
 * SHA-256 of its visible text. A test fails when the text changes; then set the date and the hash,
 * and move the old version to PREVIOUS_PRIVACY_POLICIES and its text to docs/privacy-policy/.
 */
export const PRIVACY_POLICY = {
  version: '2026-12-29',
  hash: '5c244600056138906a6cd5ed60cb4030cb7077fbe1a19d63219852622d4faaec',
} as const

/** Replaced versions. Inquiries still refer to them, so never remove one. */
export const PREVIOUS_PRIVACY_POLICIES = [
  { version: '2026-02-15', hash: '07edc6619f423c8316f7658b736bbd0c083cc5653ee39d1467b14a66eeb6b06d' },
  { version: '2026-12-27', hash: '2116168a699cb322699f62b9888b299e2d44aa2a8310143b7e6be6514a8fc122' },
] as const
