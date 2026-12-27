import { after } from 'next/server'

/**
 * Runs work once the response is sent, without the caller waiting for it. Vercel may freeze
 * the function after the response, so a plain unawaited promise can run minutes later or never;
 * `after` keeps the function alive until the work is done. Failures are logged, never thrown.
 */
export function afterResponse(label: string, work: () => Promise<unknown>): void {
  const run = async () => {
    try {
      await work()
    } catch (error) {
      console.error(`[after-response] ${label} failed:`, error)
    }
  }
  try {
    after(run)
  } catch {
    void run() // outside a request (scripts, tests)
  }
}
