/**
 * Closes the network for tests. Loaded first by every Jest config, before any application code.
 *
 * Every TCP connection in Node (fetch, undici, http, http2, tls, the Stripe, Supabase and Resend SDKs)
 * goes through net.Socket.prototype.connect, so it is stopped there, before the first byte.
 *
 * Loopback is closed too: a proxy on 127.0.0.1 can forward a request and add real credentials to it.
 * TEST_ALLOW_LOCAL_PORTS=3000,5432 opens single local ports, never the port of a configured proxy.
 * No setting opens any other host.
 */
const net = require('net')
const dgram = require('dgram')
const dns = require('dns')

const MARK = Symbol.for('liftgo.test.network-guard')
const PROXY_VARIABLES = /^(npm_config_|yarn_|docker_|global_agent_)?(https?|all|ftp)_proxy$|^node_use_env_proxy$/i

/**
 * Jest gives every test file its own copy of this module and of process.env, but `net` is one for the
 * whole process. So the state lives on the installed function: proxy ports stay known after their
 * variables are removed, and the settings are those of the file that runs now.
 */
const state = net.Socket.prototype.connect[MARK] ?? { proxyPorts: new Set(), env: process.env }

/** Also without a scheme, and with the port left out because it is the usual one. */
function proxyPort(value) {
  const address = value?.trim()
  if (!address) return undefined
  try {
    const { port, protocol } = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `http://${address}`)
    return port || (protocol.startsWith('socks') ? '1080' : protocol === 'https:' ? '443' : '80')
  } catch {
    return undefined // not an address, or a switch such as NODE_USE_ENV_PROXY
  }
}

function closeProxies(env = process.env) {
  for (const name of Object.keys(env)) {
    if (!PROXY_VARIABLES.test(name)) continue
    const port = proxyPort(env[name])
    if (port) state.proxyPorts.add(port)
    delete env[name]
  }
}

function allowed(host, port) {
  const ports = (state.env.TEST_ALLOW_LOCAL_PORTS ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  return ['127.0.0.1', '::1', 'localhost'].includes(String(host ?? 'localhost'))
    && ports.includes(String(port)) && !state.proxyPorts.has(String(port))
}

function refuse(target) {
  return Object.assign(new Error(`Test network is closed: ${target}`), { code: 'ERR_TEST_NETWORK_CLOSED' })
}

/** The forms of connect(): (options), (port, host), (path), and the array Node passes internally. */
function destination(args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args
  if (first && typeof first === 'object') return first
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first }
  return { port: first, host: typeof second === 'string' ? second : undefined }
}

function install() {
  state.env = process.env
  closeProxies()
  if (net.Socket.prototype.connect[MARK]) return

  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function guardedConnect(...args) {
    const { host, port, path } = destination(args)
    if (!path && allowed(host, port)) return connect.apply(this, args)
    const error = refuse(path ?? `${host ?? 'localhost'}:${port}`)
    // Like a refused connection: clients report it through their usual error path
    process.nextTick(() => this.destroy(error))
    return this
  }
  net.Socket.prototype.connect[MARK] = state

  const refuseNow = (name) => () => { throw refuse(name) }
  dgram.Socket.prototype.send = refuseNow('udp')
  dgram.Socket.prototype.connect = refuseNow('udp')

  const lookup = dns.lookup
  const local = (host) => !host || ['localhost', '127.0.0.1', '::1', '0.0.0.0', '::'].includes(host)
  dns.lookup = (host, ...rest) => (local(host) ? lookup(host, ...rest) : rest.at(-1)(refuse(`dns ${host}`)))
  const lookupPromise = dns.promises.lookup
  dns.promises.lookup = async (host, ...rest) => {
    if (!local(host)) throw refuse(`dns ${host}`)
    return lookupPromise(host, ...rest)
  }
  for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    for (const name of Object.keys(Object.getOwnPropertyDescriptors(target))) {
      if (!/^(resolve|reverse)/.test(name)) continue
      target[name] = target === dns || target === dns.Resolver.prototype
        ? (...args) => args.at(-1)(refuse('dns'))
        : async () => { throw refuse('dns') }
    }
  }
}

module.exports = { install, refuse, closeProxies, proxyPort }
