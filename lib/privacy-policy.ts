/**
 * The published privacy policy (app/privacy/page.tsx), stored with every guest inquiry. The hash is
 * SHA-256 of its visible text. A test fails when the text changes; then set the date and the hash,
 * and move the old version to PREVIOUS_PRIVACY_POLICIES and its text to docs/privacy-policy/.
 */
export const PRIVACY_POLICY = {
  version: '2027-01-02',
  hash: 'f39fc864ff8d0da2d1da2d165c1b0493a37a680a0172e3978a5ffe7b1d5f6e68',
} as const

/** Replaced versions. Inquiries still refer to them, so never remove one. */
export const PREVIOUS_PRIVACY_POLICIES = [
  { version: '2026-02-15', hash: '07edc6619f423c8316f7658b736bbd0c083cc5653ee39d1467b14a66eeb6b06d' },
  { version: '2026-12-27', hash: '2116168a699cb322699f62b9888b299e2d44aa2a8310143b7e6be6514a8fc122' },
  { version: '2026-12-31', hash: '965be67702b39a7b8908a69e9df33a293b67d24fbb2c86515e024b186a08daef' },
  { version: '2027-01-01', hash: 'fb6b6fea0605e180a1dbd37ffc3c789cd2da0e493ce0cb1f43bf00220cca1e3b' },
] as const
