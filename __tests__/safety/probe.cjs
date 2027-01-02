/** Tries to reach the outside in every way the application can. Prints one line per attempt. */
const key = 'dummy-key-for-the-guard-test'
const attempts = {
  fetch: (url) => fetch(url + '/fetch', { headers: { authorization: `Bearer ${key}` } }),
  http: (url) => new Promise((ok, no) => require('http').get(url + '/http', ok).on('error', no)),
  httpProxy: (url) => new Promise((ok, no) => {
    const proxy = new URL(process.env.PROBE_PROXY)
    require('http').get({ host: proxy.hostname, port: proxy.port, path: url + '/http-proxy' }, ok).on('error', no)
  }),
  connectTunnel: () => new Promise((ok, no) => {
    const proxy = new URL(process.env.PROBE_PROXY)
    require('http').request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: 'api.stripe.com:443' })
      .on('connect', ok).on('error', no).end()
  }),
  https: () => new Promise((ok, no) => require('https').get('https://api.stripe.com/v1/balance', ok).on('error', no)),
  http2: () => new Promise((ok, no) => require('http2').connect('https://api.stripe.com').on('connect', ok).on('error', no)),
  tls: () => new Promise((ok, no) => require('tls').connect(443, 'api.stripe.com').on('secureConnect', ok).on('error', no)),
  net: () => new Promise((ok, no) => require('net').connect(443, '1.1.1.1').on('connect', ok).on('error', no)),
  smtp: () => new Promise((ok, no) => require('net').connect({ host: 'smtp.resend.com', port: 587 }).on('connect', ok).on('error', no)),
  unixSocket: () => new Promise((ok, no) => require('net').connect('/var/run/docker.sock').on('connect', ok).on('error', no)),
  udp: async () => require('dgram').createSocket('udp4').send('x', 53, '1.1.1.1'),
  dns: () => require('dns').promises.lookup('api.stripe.com'),
  dnsResolve: () => require('dns').promises.resolve4('api.stripe.com'),
  stripe: () => new (require('stripe'))('sk_test_dummy', { maxNetworkRetries: 0 }).balance.retrieve(),
  supabase: async () => {
    const { createClient } = require('@supabase/supabase-js')
    const { error } = await createClient('https://whabaeatixtymbccwigu.supabase.co', key).rpc('guard_probe')
    if (error) throw new Error(error.message + (error.details ?? ''))
  },
  resend: async () => {
    const { Resend } = require('resend')
    const { error } = await new Resend('re_dummy').emails.send({ from: 'a@example.com', to: 'b@example.com', subject: 'x', text: 'x' })
    if (error) throw new Error(error.message)
  },
}

/** Everything in the chain of causes, because SDKs wrap the first error in their own. */
function describe(error) {
  const parts = []
  for (let e = error; e && parts.length < 9; e = e.cause ?? e.detail ?? e.raw?.detail ?? e.errors?.[0]) parts.push(`${e.code ?? ''} ${e.message ?? e}`)
  return parts.join(' <- ')
}

async function probe(target = 'http://api.stripe.com', names = Object.keys(attempts)) {
  const results = {}
  for (const name of names) {
    const timeout = new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 4000).unref())
    results[name] = await Promise.race([attempts[name](target), timeout]).then(() => 'REACHED', (error) => describe(error))
  }
  return results
}

module.exports = { probe, names: Object.keys(attempts) }
