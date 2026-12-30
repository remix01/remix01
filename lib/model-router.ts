// Model routing: Haiku for simple messages, Sonnet for complex ones
// Expected distribution: ~80% Haiku, ~20% Sonnet

import { CLAUDE_COSTS } from '@/lib/ai/models'

export type ModelSelection = {
  modelId: string
  reason: string
  complexityScore: number
}

// Patterns that indicate a complex query needing Sonnet
// All regexes are safe: they avoid nested quantifiers and use limited repetition.
const COMPLEX_PATTERNS = [
  /primerjaj|primerjava/i,                     // comparison
  /izračunaj|kalkulacija|cena/i,               // calculation/pricing
  /analiz|strategij/i,                         // analysis
  /razloži|pojasni|kako deluje/i,              // detailed explanation
  /pravno|zakonodaj|davek/i,                   // legal/tax
]

// Additional complex indicators that are easier to test with includes
const COMPLEX_KEYWORDS = [
  'pros and cons',
  'prednosti in slabosti',
  'korak po korak',
  'navodila',
  'projekt',
  'vrednost',
]

// Maximum length to avoid ReDoS attacks
const MAX_ANALYSIS_LENGTH = 500

export function selectModel(message: string): ModelSelection {
  const trimmed = message.trim()
  // Limit length to prevent ReDoS
  const safeInput = trimmed.length > MAX_ANALYSIS_LENGTH 
    ? trimmed.slice(0, MAX_ANALYSIS_LENGTH) 
    : trimmed

  const wordCount = safeInput.split(/\s+/).length
  const charCount = safeInput.length

  let complexityScore = 0

  // Length-based scoring
  if (wordCount > 30) complexityScore += 3
  else if (wordCount > 15) complexityScore += 2
  else if (wordCount > 8) complexityScore += 1

  if (charCount > 200) complexityScore += 2
  else if (charCount > 100) complexityScore += 1

  // Pattern-based scoring using safe regexes
  for (const pattern of COMPLEX_PATTERNS) {
    if (pattern.test(safeInput)) {
      complexityScore += 2
      break
    }
  }

  // Keyword-based scoring (safe string search)
  const lowerInput = safeInput.toLowerCase()
  for (const kw of COMPLEX_KEYWORDS) {
    if (lowerInput.includes(kw.toLowerCase())) {
      complexityScore += 2
      break
    }
  }

  // Special case: project with money amount (use limited regex)
  const moneyPattern = /projekt.{0,50}\d+\s*€/i
  if (moneyPattern.test(safeInput)) {
    complexityScore += 2
  }

  // Question marks and multiple sentences
  const sentenceCount = (safeInput.match(/[.!?]/g) ?? []).length
  if (sentenceCount > 2) complexityScore += 1

  if (complexityScore >= 4) {
    return {
      modelId: 'claude-sonnet-4-6',
      reason: `complex (score: ${complexityScore})`,
      complexityScore,
    }
  }

  return {
    modelId: 'claude-haiku-4-5-20251001',
    reason: `simple (score: ${complexityScore})`,
    complexityScore,
  }
}

// Token cost in USD per 1M tokens (as of 2026)
const MODEL_COSTS: Record<string, { input: number; output: number }> = {
  'claude-haiku-4-5-20251001': { input: 1.0, output: 5.0 },
  'claude-sonnet-4-6': { input: 3.0, output: 15.0 },
  ...CLAUDE_COSTS,
  'gpt-6-luna': { input: 0.1, output: 0.5 },
}

export function estimateCost(modelId: string, inputTokens: number, outputTokens: number): number {
  const costs = MODEL_COSTS[modelId] ?? MODEL_COSTS['claude-sonnet-4-6']
  return (inputTokens / 1_000_000) * costs.input + (outputTokens / 1_000_000) * costs.output
}
