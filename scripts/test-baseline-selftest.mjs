/** The comparison must notice every kind of loss. Run with: node --test scripts/test-baseline-selftest.mjs */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compare, readResults } from './test-baseline.mjs'

const KNOWN = {
  'a.test.ts': { one: 'passed', two: 'passed', bad: 'failed' },
  'b.test.ts': 'not started',
}
const found = (change) => {
  const now = structuredClone(KNOWN)
  change(now)
  return Object.fromEntries(Object.entries(compare(KNOWN, now)).filter(([, tests]) => tests.length))
}

test('the same result has no changes', () => assert.deepEqual(found(() => {}), {}))
test('a new failure, although the number of failures stays the same', () => assert.deepEqual(
  found((now) => { now['a.test.ts'].one = 'failed'; now['a.test.ts'].bad = 'passed' }),
  { failed: ['a.test.ts › one'], fixed: ['a.test.ts › bad'] }))
test('a newly skipped test, also one that failed before', () => assert.deepEqual(
  found((now) => { now['a.test.ts'].one = 'skipped'; now['a.test.ts'].bad = 'skipped' }),
  { skipped: ['a.test.ts › one', 'a.test.ts › bad'] }))
test('a test that disappeared or was renamed', () => assert.deepEqual(
  found((now) => { delete now['a.test.ts'].two; now['a.test.ts'].three = 'passed' }),
  { missing: ['a.test.ts › two'], added: ['a.test.ts › three'] }))
test('a file that disappeared, started or not', () => assert.deepEqual(
  found((now) => { delete now['a.test.ts']; delete now['b.test.ts'] }),
  { missing: ['a.test.ts › one', 'a.test.ts › two', 'a.test.ts › bad', 'b.test.ts'] }))
test('a file that no longer starts', () => assert.deepEqual(
  found((now) => { now['a.test.ts'] = 'not started' }), { notStarted: ['a.test.ts'] }))
test('failures behind a file that now starts', () => assert.deepEqual(
  found((now) => { now['b.test.ts'] = { x: 'passed', y: 'failed' } }), { failed: ['b.test.ts › y'], added: ['b.test.ts › x'] }))

test('notices an error outside the tests, also next to a known failure', () => {
  const suite = (message, ...statuses) => ({
    name: '/r/a.test.ts', status: 'failed', message, assertionResults: statuses.map((status, n) => ({ ancestorTitles: [], title: `t${n}`, status })),
  })
  const read = (one) => readResults([{ testResults: [one] }], '/r')['a.test.ts']
  const key = '(error outside the tests)'
  assert.equal(read(suite('', 'passed'))[key], 'failed')
  assert.equal(read(suite('● Test suite failed to run', 'passed', 'failed'))[key], 'failed')
  assert.equal(read(suite('● t1', 'passed', 'failed'))[key], undefined)
})

test('reads Jest results: skipped kinds, repeated names and files without tests', () => {
  const result = (title, status) => ({ ancestorTitles: ['group'], title, status })
  assert.deepEqual(readResults([{ testResults: [
    { name: '/r/a.test.ts', assertionResults: [result('x', 'passed'), result('x', 'failed'), result('y', 'pending'), result('z', 'todo')] },
    { name: '/r/b.test.ts', assertionResults: [] },
  ] }], '/r'), {
    'a.test.ts': { 'group › x': 'passed', 'group › x (#2)': 'failed', 'group › y': 'skipped', 'group › z': 'skipped' },
    'b.test.ts': 'not started',
  })
})

test('an error outside the tests that is gone is a fix, but not when the file is gone too', () => {
  const key = '(error outside the tests)'
  const known = { 'a.test.ts': { one: 'passed', [key]: 'failed' } }
  const changes = (now) => Object.fromEntries(Object.entries(compare(known, now)).filter(([, tests]) => tests.length))
  assert.deepEqual(changes(known), {})
  assert.deepEqual(changes({ 'a.test.ts': { one: 'passed' } }), { fixed: [`a.test.ts › ${key}`] })
  assert.deepEqual(changes({ 'a.test.ts': {} }), { missing: ['a.test.ts › one'], fixed: [`a.test.ts › ${key}`] })
  assert.deepEqual(changes({}), { missing: ['a.test.ts › one', `a.test.ts › ${key}`] })
  assert.deepEqual(changes({ 'a.test.ts': 'not started' }), { notStarted: ['a.test.ts'] })
})
