const nextJest = require('next/jest')

const createJestConfig = nextJest({ dir: './' })

/** @type {import('jest').Config} */
const config = {
  testEnvironment: 'node',
  // Must stay first: closes the network and refuses production keys
  setupFiles: ['<rootDir>/__tests__/safety/setup.cjs', '<rootDir>/__tests__/marketplace/setup.ts'],
  setupFilesAfterEnv: ['<rootDir>/__tests__/safety/after-setup.cjs'],
  testMatch: ['**/__tests__/marketplace/**/*.test.ts'],
  moduleNameMapper: {
    '^server-only$': '<rootDir>/__tests__/helpers/server-only.mock.js',
    '^@/(.*)$': '<rootDir>/$1',
    // uuid v11+ ships ESM-only — shim to crypto.randomUUID for Jest (CommonJS)
    '^uuid$': '<rootDir>/__tests__/marketplace/helpers/uuidShim.ts',
  },
  testTimeout: 30000,
}

module.exports = createJestConfig(config)
