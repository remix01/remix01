/** Checks again after the other setup files, because some of them load .env.test and .env.local. */
require('./network-guard.cjs').closeProxies()
const environment = require('./environment-guard.cjs')
environment.assertSafe()
environment.removeKeys()
