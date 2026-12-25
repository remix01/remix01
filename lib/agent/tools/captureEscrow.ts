import type { AgentContext } from '../context'

/**
 * Authorised money is collected at the release. A chat tool must not move money, and must
 * not write a status that Stripe has not confirmed.
 */
export async function captureEscrow(
  _params: Record<string, unknown>,
  _context: AgentContext
): Promise<{ escrowId: string; status: string }> {
  throw { success: false, error: 'Denarja prek pomočnika ni mogoče premikati. Uporabite gumb v aplikaciji.', code: 403 }
}
