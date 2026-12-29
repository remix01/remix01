import { jest } from '@jest/globals'
import { validateConfiguredTestTargets } from './helpers/isolatedEnvironment'

beforeAll(() => validateConfiguredTestTargets())

;(globalThis as any).vi = {
  fn: jest.fn.bind(jest),
  mock: jest.mock.bind(jest),
  clearAllMocks: jest.clearAllMocks.bind(jest),
}
