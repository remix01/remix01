export interface ConnectStatus {
  isComplete: boolean
  hasAccount: boolean
  needsInfo: boolean
  /** The craftsman can start or continue the registration now */
  onboardingEnabled: boolean
}

/** Reads the state from Stripe and saves it to the profile. */
export async function fetchConnectStatus(): Promise<ConnectStatus> {
  const response = await fetch('/api/stripe/connect/status')
  if (!response.ok) throw new Error('Stripe status not read')
  return response.json()
}

async function post(path: string) {
  const response = await fetch(`/api/stripe/connect/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  return response.json()
}

/** Opens the registration at Stripe. An existing account is continued, not created again. */
export async function openStripeOnboarding() {
  await post('create-account')
  const { url } = await post('create-onboarding-link')
  window.location.href = url
}
