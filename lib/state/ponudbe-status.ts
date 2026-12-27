const INVALID_TRANSITION_MESSAGE = 'Neveljaven prehod statusa.'

export const PONUDBA_TRANSITIONS: Record<string, string[]> = {
  draft: ['poslana', 'umaknjena'],
  poslana: ['sprejeta', 'zavrnjena', 'umaknjena', 'preklicana'],
  sprejeta: [],
  zavrnjena: [],
  umaknjena: [],
  preklicana: [],
}

export function canTransitionPonudba(fromStatus: string, toStatus: string): boolean {
  if (fromStatus === toStatus) return true
  const allowed = PONUDBA_TRANSITIONS[fromStatus] ?? []
  return allowed.includes(toStatus)
}

export function assertPonudbaTransition(fromStatus: string, toStatus: string): void {
  if (!canTransitionPonudba(fromStatus, toStatus)) {
    throw new Error(INVALID_TRANSITION_MESSAGE)
  }
}

/**
 * Whether the customer may accept this offer. Same conditions as the accept_ponudba function in
 * the database, so the button shows exactly when accepting works.
 */
export function canAcceptPonudba(
  offer: { status: string; obrtnik_id: string },
  inquiry: { status: string; obrtnik_id?: string | null }
): boolean {
  if (offer.status !== 'poslana') return false
  if (inquiry.status === 'dodeljeno') return offer.obrtnik_id === inquiry.obrtnik_id
  return inquiry.status === 'odprto'
}
