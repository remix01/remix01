/** First entry of `setupFiles` in every Jest config. */
require('./network-guard.cjs').install()
const environment = require('./environment-guard.cjs')
environment.assertSafe()
environment.removeKeys()

// curl, psql or another Node process would not have the guard, and a worker thread has its own `net`.
// Mocked only for the test files: Jest itself starts its workers the usual way.
const { refuse } = require('./network-guard.cjs')
const { isLocalCommand, isLocalFile } = require('./programs.cjs')

const childProcess = () => {
  const real = jest.requireActual('child_process')
  const only = (isAllowed, name) => [name, (...args) => {
    if (!isAllowed(...args)) throw refuse(`child_process.${name}`)
    return real[name](...args)
  }]
  return {
    ...real,
    ...Object.fromEntries([
      ...['exec', 'execSync'].map((name) => only(isLocalCommand, name)),
      ...['execFile', 'execFileSync'].map((name) => only(isLocalFile, name)),
      ...['spawn', 'spawnSync', 'fork'].map((name) => only(() => false, name)),
    ]),
  }
}
const workerThreads = () => ({
  ...jest.requireActual('worker_threads'),
  Worker: class { constructor() { throw refuse('Worker') } },
})
for (const prefix of ['', 'node:']) {
  jest.doMock(`${prefix}child_process`, childProcess)
  jest.doMock(`${prefix}worker_threads`, workerThreads)
}
