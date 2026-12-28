import { projectCategoryOptions } from '@/lib/portfolio-categories'

const ACTIVE = ['Elektrika', 'Tesarstvo']

it('offers the active categories', () => {
  expect(projectCategoryOptions(ACTIVE, '')).toEqual(ACTIVE)
  expect(projectCategoryOptions(ACTIVE, 'Elektrika')).toEqual(ACTIVE)
})

it('keeps a saved category that is no longer active, so that editing does not drop it', () => {
  expect(projectCategoryOptions(ACTIVE, 'Streha')).toEqual(['Streha', ...ACTIVE])
  expect(projectCategoryOptions([], 'Streha')).toEqual(['Streha'])
})
