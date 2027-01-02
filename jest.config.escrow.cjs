const nextJest = require('next/jest')

const createJestConfig = nextJest({
  dir: './',
})

/** @type {import('jest').Config} */
const config = {
  testEnvironment: 'node',
  // Must stay first: closes the network and refuses production keys
  setupFiles: ['<rootDir>/__tests__/safety/setup.cjs', '<rootDir>/__tests__/escrow/setup.ts'],
  setupFilesAfterEnv: ['<rootDir>/__tests__/safety/after-setup.cjs'],
  testMatch: ['**/__tests__/escrow/**/*.test.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
  collectCoverageFrom: [
    'lib/audit.ts',
    'lib/stripe.ts',
    'lib/escrow.ts',
    'lib/loyalty/commissionCalculator.ts',
    'app/api/webhooks/stripe/route.ts',
    'app/api/escrow/**/*.ts',
    'app/api/cron/escrow-auto-release/route.ts',
  ],
  coverageThreshold: {
    global: {
      lines: 80,
      functions: 80,
      branches: 70,
      statements: 80,
    },
  },
  testTimeout: 30000,
}

module.exports = createJestConfig(config)
