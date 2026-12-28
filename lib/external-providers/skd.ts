/**
 * Main activity (SKD 2025) → category slugs. Do not add codes of the older SKD 2008: some mean
 * something else now, for example roofing moved from 43.910 to 43.410. Activities that fit no single
 * trade are left out on purpose: a missing provider is better than one in the wrong category.
 */
const CATEGORIES: Record<string, string[]> = {
  '41.000': ['gradbena-dela'],
  '43.210': ['elektrika'],
  '43.220': ['vodovodna-dela', 'ogrevanje-klima'], // water, heating and air conditioning are one activity
  '43.310': ['fasaderstvo'],
  '43.330': ['keramika'],
  '43.342': ['slikopleskarstvo'],
  '43.410': ['stresna-dela'],
  '49.420': ['selitev'],
  '81.210': ['ciscenje'],
  '81.300': ['vrtnarstvo'],
  '95.240': ['pohistvo'],
}

/** "G43.210", "43.210" and "43210" → "43.210"; null for anything but a full five-digit code */
export function skdCode(value: unknown): string | null {
  const match = /^[A-Z]?\s*(\d{2})\.?(\d{3})$/i.exec(String(value ?? '').trim())
  return match ? `${match[1]}.${match[2]}` : null
}

export const categoriesForSkd = (code: string): string[] => CATEGORIES[code] ?? []
