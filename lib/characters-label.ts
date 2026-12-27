/** "1 znak", "2 znaka", "3 znaki", "5 znakov" */
export function charactersLabel(count: number): string {
  const n = count % 100
  return `${count} ${n === 1 ? 'znak' : n === 2 ? 'znaka' : n === 3 || n === 4 ? 'znaki' : 'znakov'}`
}
