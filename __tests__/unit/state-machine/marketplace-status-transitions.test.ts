import { assertPovprasevanjeTransition, canTransitionPovprasevanje } from '@/lib/state/povprasevanja-status'
import { assertPonudbaTransition, canTransitionPonudba } from '@/lib/state/ponudbe-status'

describe('marketplace status transitions', () => {
  test('allows valid povprasevanje transitions', () => {
    expect(canTransitionPovprasevanje('odprto', 'dodeljeno')).toBe(true)
    expect(canTransitionPovprasevanje('odprto', 'arhivirano')).toBe(true)
    expect(() => assertPovprasevanjeTransition('v_izvedbi', 'sporno')).not.toThrow()
  })

  test('accepting an offer moves an open or direct request to v_teku', () => {
    expect(canTransitionPovprasevanje('odprto', 'v_teku')).toBe(true)
    expect(canTransitionPovprasevanje('dodeljeno', 'v_teku')).toBe(true)
    expect(canTransitionPovprasevanje('v_teku', 'zakljuceno')).toBe(true)
    expect(canTransitionPovprasevanje('v_teku', 'preklicano')).toBe(false)
  })

  test('blocks invalid povprasevanje transitions', () => {
    expect(canTransitionPovprasevanje('odprto', 'zakljuceno')).toBe(false)
    expect(() => assertPovprasevanjeTransition('odprto', 'zakljuceno')).toThrow('Neveljaven prehod statusa.')
    expect(canTransitionPovprasevanje('arhivirano', 'odprto')).toBe(false)
  })

  test('allows valid ponudba transitions', () => {
    expect(canTransitionPonudba('poslana', 'sprejeta')).toBe(true)
    expect(canTransitionPonudba('poslana', 'umaknjena')).toBe(true)
    expect(() => assertPonudbaTransition('poslana', 'zavrnjena')).not.toThrow()
  })

  test('blocks invalid ponudba transitions', () => {
    expect(canTransitionPonudba('sprejeta', 'zavrnjena')).toBe(false)
    expect(() => assertPonudbaTransition('sprejeta', 'zavrnjena')).toThrow('Neveljaven prehod statusa.')
    expect(canTransitionPonudba('umaknjena', 'poslana')).toBe(false)
  })
})
