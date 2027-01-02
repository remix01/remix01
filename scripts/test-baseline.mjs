/**
 * Runs the main Jest suite and compares every test, by name, with __tests__/baseline/baseline.json.
 *
 *   pnpm test:baseline                     run and compare
 *   pnpm test:baseline --results a.json    compare finished results (several files for shards)
 *   pnpm test:baseline --update            record new passing tests and fixed failures
 *   ... --update --accept-losses           also record new failures, missing and skipped tests: needs a reason in the PR
 *
 * The list must match exactly in both directions, otherwise a test that is not on it could disappear unnoticed.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const baselineFile = path.join(root, '__tests__/baseline/baseline.json')

const SUITE_ERROR = '(error outside the tests)'

/** { 'file': { 'full name': 'passed' | 'failed' | 'skipped' } }; a file that did not start has the value 'not started'. */
export function readResults(reports, directory = root) {
  const files = {}
  for (const report of reports) {
    for (const suite of report.testResults) {
      const file = path.relative(directory, suite.name).split(path.sep).join('/')
      if (file in files) throw new Error(`${file} is in more than one result`)
      if (!suite.assertionResults.length) {
        files[file] = 'not started'
        continue
      }
      const tests = (files[file] = {})
      for (const { ancestorTitles, title, status } of suite.assertionResults) {
        const name = [...ancestorTitles, title].join(' › ')
        let unique = name
        for (let n = 2; unique in tests; n++) unique = `${name} (#${n})`
        tests[unique] = status === 'passed' || status === 'failed' ? status : 'skipped'
      }
      // An error outside the tests, such as in afterAll, fails the file although every test passed
      const outside = suite.message?.includes('Test suite failed to run')
      if (suite.status === 'failed' && (outside || !Object.values(tests).includes('failed'))) tests[SUITE_ERROR] = 'failed'
    }
  }
  return files
}

const flatten = (files) => new Map(Object.entries(files).flatMap(([file, tests]) =>
  typeof tests === 'string' ? [[file, tests]] : Object.entries(tests).map(([name, status]) => [`${file} › ${name}`, status])))

export function compare(known, now) {
  const [before, after] = [flatten(known), flatten(now)]
  const changes = { failed: [], notStarted: [], skipped: [], missing: [], fixed: [], added: [] }
  for (const [test, status] of after) {
    if (before.get(test) === status) continue
    if (status === 'failed') changes.failed.push(test)
    else if (status === 'not started') changes.notStarted.push(test)
    else if (status === 'skipped') changes.skipped.push(test)
    else (before.has(test) ? changes.fixed : changes.added).push(test)
  }
  for (const test of before.keys()) {
    // Tests of a file that did not start are reported once, as the file; one that now starts is no loss
    const file = test.split(' › ')[0]
    // An error outside the tests is recorded only while it happens: gone means repaired, if the file still runs
    if (test === `${file} › ${SUITE_ERROR}` && !after.has(test) && typeof now[file] === 'object') {
      changes.fixed.push(test)
      continue
    }
    if (!after.has(test) && after.get(file) !== 'not started' && !(before.get(test) === 'not started' && file in now)) {
      changes.missing.push(test)
    }
  }
  return changes
}

const LOSSES = { failed: 'New failures', notStarted: 'Suites that no longer start', skipped: 'Newly skipped', missing: 'Disappeared' }
const GAINS = { fixed: 'Now pass', added: 'Not on the list yet' }

function runJest() {
  const directory = mkdtempSync(path.join(tmpdir(), 'baseline-'))
  const output = path.join(directory, 'results.json')
  // Nothing from the surroundings: no keys, no proxies, no preloaded code
  const env = { PATH: process.env.PATH, HOME: directory, TMPDIR: directory, TZ: 'UTC', LANG: 'C.UTF-8', CI: 'true', NODE_ENV: 'test' }
  const arguments_ = ['node_modules/jest/bin/jest.js', '--config', 'jest.config.cjs', '--json', `--outputFile=${output}`, '--silent', '--maxWorkers=3']
  try {
    // At least two workers: some suites end their process
    spawnSync(process.execPath, arguments_, { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] })
    if (!existsSync(output)) throw new Error('Jest wrote no results')
    return [JSON.parse(readFileSync(output, 'utf8'))]
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)))

function main(options) {
  const at = options.indexOf('--results')
  const reports = at < 0 ? runJest()
    : options.slice(at + 1).filter((option) => !option.startsWith('--')).map((file) => JSON.parse(readFileSync(file, 'utf8')))
  const now = readResults(reports)
  const known = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : {}
  const changes = compare(known, now)

  const counts = {}
  for (const status of flatten(now).values()) counts[status] = (counts[status] ?? 0) + 1
  console.log('Result:', counts)
  for (const [kind, title] of Object.entries({ ...LOSSES, ...GAINS })) {
    if (changes[kind].length) console.log(`\n${title} (${changes[kind].length}):\n${changes[kind].map((test) => `  - ${test}`).join('\n')}`)
  }

  const losses = Object.keys(LOSSES).some((kind) => changes[kind].length)
  const gains = Object.keys(GAINS).some((kind) => changes[kind].length)
  if (!losses && !gains) return console.log('\nEvery test is as recorded.')
  if (options.includes('--update') && (!losses || options.includes('--accept-losses'))) {
    const files = Object.fromEntries(Object.entries(now).map(([file, tests]) => [file, typeof tests === 'string' ? tests : sorted(tests)]))
    writeFileSync(baselineFile, `${JSON.stringify(sorted(files), null, 1)}\n`)
    return console.log('\nThe list is updated.')
  }
  console.log(losses ? '\nRepair the tests. The list is not the place to hide a loss.' : '\nRun `pnpm test:baseline --update` and commit the list.')
  process.exitCode = 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
