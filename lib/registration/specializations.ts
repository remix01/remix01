/**
 * What a craftsman can pick at sign-up: the active categories, then services that no single
 * category covers. Those are shown on the profile as text; the craftsman or an administrator
 * picks the category later.
 */
export function signUpSpecializations(categories: Array<{ name: string; slug: string }>): string[] {
  // Once joinery is a category of its own, joiners must pick it to get inquiries.
  const hasJoinery = categories.some(({ slug }) => slug === 'mizarstvo')
  return [
    ...categories.map(({ name }) => name),
    hasJoinery ? 'Kovinarstvo' : 'Mizarstvo & kovinarstvo',
    'Okna, vrata & senčila',
    'Zaključna dela',
    'Poslovne storitve',
  ]
}
