/** Only the exact word switches a flag on, as described in ENV_FLAGS.md. */

/** Shows external providers next to the search results. */
export const isExternalProvidersEnabled = () => process.env.EXTERNAL_PROVIDERS_ENABLED === 'true'

/** Lets the cron job read the public register. */
export const isExternalSyncEnabled = () => process.env.EXTERNAL_PROVIDERS_SYNC_ENABLED === 'true'
