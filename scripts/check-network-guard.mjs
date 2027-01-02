/**
 * Proof outside Jest that the guard, and not the lack of a route, stops requests.
 * A local proxy adds a credential to everything it gets, like the one in cloud sessions. Without the
 * guard the request must arrive with the added credential; with the guard nothing may arrive.
 */
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const safety = fileURLToPath(new URL('../__tests__/safety/', import.meta.url))

if (process.argv[2] === 'child') {
  const require = createRequire(import.meta.url)
  if (process.argv[3] === 'guarded') require(`${safety}network-guard.cjs`).install()
  const { probe } = require(`${safety}probe.cjs`)
  // Without the guard only requests that end at the local proxy
  const results = await probe('http://service.test', process.argv[3] === 'guarded' ? undefined : ['fetch', 'httpProxy', 'connectTunnel'])
  console.log(JSON.stringify(results))
  process.exit(0)
}

const seen = []
const proxy = http.createServer((request, response) => {
  request.headers.authorization = 'Bearer added-by-the-proxy'
  seen.push(`${request.url} ${request.headers.authorization}`)
  response.end('ok')
})
proxy.on('connect', (request, socket) => {
  seen.push(`CONNECT ${request.url}`)
  socket.end('HTTP/1.1 200 OK\r\n\r\n')
})
await new Promise((done) => proxy.listen(0, '127.0.0.1', done))
const address = `http://127.0.0.1:${proxy.address().port}`

const run = (mode) => new Promise((done, fail) => {
  seen.length = 0
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'child', mode], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      PATH: process.env.PATH, PROBE_PROXY: address, NODE_USE_ENV_PROXY: '1',
      HTTP_PROXY: address, HTTPS_PROXY: address, http_proxy: address, https_proxy: address,
    },
  })
  let output = ''
  child.stdout.on('data', (data) => { output += data })
  child.on('close', (code) => (code ? fail(new Error(`probe ended with ${code}`)) : done({ results: JSON.parse(output), seen: [...seen] })))
})

const open = await run('open')
const guarded = await run('guarded')
proxy.close()

console.log('Without the guard the proxy received:', open.seen)
console.log('With the guard the proxy received:', guarded.seen)
console.table(guarded.results)
const reached = Object.entries(guarded.results).filter(([, result]) => result === 'REACHED' || result.includes('timeout'))
const proved = open.seen.some((line) => line.includes('added-by-the-proxy')) && open.seen.some((line) => line.startsWith('CONNECT'))
if (!proved) throw new Error('The control run did not reach the proxy, so this check proves nothing')
if (guarded.seen.length || reached.length) throw new Error(`The guard let through: ${reached.map(([name]) => name).join(', ')}`)
console.log('OK: the guard stops every attempt before the first byte.')
