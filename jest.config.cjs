/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
    '^server-only$': '<rootDir>/__tests__/helpers/server-only.mock.js',
  },
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
    // uuid has only ES modules, which Jest cannot load as they are
    '/node_modules/uuid/.+\\.js$': ['ts-jest', { tsconfig: { allowJs: true, module: 'commonjs', target: 'es2022' }, isolatedModules: true, diagnostics: false }],
  },
  testPathIgnorePatterns: [
    '/node_modules/',
    '/.next/',
    '<rootDir>/.claude/worktrees/',
    '<rootDir>/resend-mcp/',
  ],
  testMatch: [
    '**/__tests__/**/*.test.[jt]s?(x)',
    '**/__tests__/**/*.contract.test.[jt]s?(x)',
    '**/*.test.[jt]s?(x)',
  ],
  transformIgnorePatterns: [
    '/node_modules/.pnpm/(?!(uuid|@supabase))',
    '/node_modules/(?!(\\.pnpm|uuid|@supabase))',
  ],
  // Must stay first: closes the network and refuses production keys
  setupFiles: ['<rootDir>/__tests__/safety/setup.cjs'],
  setupFilesAfterEnv: ['<rootDir>/__tests__/safety/after-setup.cjs', '<rootDir>/__tests__/setup-jest.ts'],
}
