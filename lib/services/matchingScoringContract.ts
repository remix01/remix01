export type ScoringPipelineVersion = 'smart-v3-production'

export interface ScoringReason {
  code: string
  message: string
  impact: number
}

export interface ScoringResult {
  candidateId: string
  score: number
  rank: number
  selected: boolean
  reasons: ScoringReason[]
  pipelineVersion: ScoringPipelineVersion
}

export interface ScoringAudit {
  selectedCandidateId: string | null
  score: number | null
  mainReasons: string[]
  pipelineVersion: ScoringPipelineVersion
}

export function buildScoringAudit(results: ScoringResult[]): ScoringAudit {
  const selected = results.find((r) => r.selected) ?? null

  return {
    selectedCandidateId: selected?.candidateId ?? null,
    score: selected?.score ?? null,
    mainReasons: selected ? selected.reasons.slice(0, 3).map((r) => r.message) : [],
    pipelineVersion: selected?.pipelineVersion ?? (results[0]?.pipelineVersion ?? 'smart-v3-production'),
  }
}
