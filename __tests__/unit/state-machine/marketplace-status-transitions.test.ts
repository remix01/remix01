import fs from 'fs'
import path from 'path'
import {
  POVPRASEVANJE_TRANSITIONS,
  assertPovprasevanjeTransition,
  canTransitionPovprasevanje,
} from '@/lib/state/povprasevanja-status'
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

  test('the last status constraint in the migrations allows every request status', () => {
    const dir = path.join(process.cwd(), 'supabase/migrations')
    const sql = fs.readdirSync(dir).sort()
      .map((file) => fs.readFileSync(path.join(dir, file), 'utf8'))
      .filter((text) => /povprasevanja_status_check\s+CHECK \(status IN/.test(text))
      .at(-1) ?? ''
    const check = sql.match(/povprasevanja_status_check\s+CHECK \(status IN \(([^)]*)\)/)?.[1] ?? ''
    const allowed = [...check.matchAll(/'(\w+)'/g)].map((m) => m[1])
    expect(allowed.sort()).toEqual(Object.keys(POVPRASEVANJE_TRANSITIONS).sort())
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
