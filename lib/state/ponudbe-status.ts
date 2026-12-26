const aliases: Record<string, string[]> = {
  draft: ['draft', 'osnutek'], poslana: ['poslana', 'poslano', 'sent', 'pending'],
  sprejeta: ['sprejeta', 'accepted'], zavrnjena: ['zavrnjena', 'rejected'],
  preklicana: ['preklicana', 'cancelled', 'canceled'], umaknjena: ['umaknjena', 'withdrawn'],
  expired: ['expired', 'potekla'],
}

export function offerStatuses(value: string) {
  return Object.values(aliases).find(group => group.includes(value)) ?? [value]
}

export function offerStatus(value: string) {
  return offerStatuses(value)[0]
}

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
  fromStatus = offerStatus(fromStatus)
  toStatus = offerStatus(toStatus)
  if (fromStatus === toStatus) return true
  const allowed = PONUDBA_TRANSITIONS[fromStatus] ?? []
  return allowed.includes(toStatus)
}

export function assertPonudbaTransition(fromStatus: string, toStatus: string): void {
  if (!canTransitionPonudba(fromStatus, toStatus)) {
    throw new Error(INVALID_TRANSITION_MESSAGE)
  }
}
