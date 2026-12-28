/** Options for the project category: active categories, plus the saved one if it has been switched off since. */
export function projectCategoryOptions(active: string[], saved: string): string[] {
  return saved && !active.includes(saved) ? [saved, ...active] : active
}
