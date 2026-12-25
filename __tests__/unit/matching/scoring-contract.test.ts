import { buildScoringAudit } from '@/lib/services/matchingScoringContract'

describe('scoring audit', () => {
  it('is empty without candidates', () => {
    expect(buildScoringAudit([])).toEqual({
      selectedCandidateId: null,
      score: null,
      mainReasons: [],
      pipelineVersion: 'smart-v3-production',
    })
  })

  it('describes the selected candidate', () => {
    const reasons = ['a', 'b', 'c', 'd'].map((message) => ({ code: message, message, impact: 1 }))
    const base = { reasons, pipelineVersion: 'smart-v3-production' as const }
    expect(
      buildScoringAudit([
        { ...base, candidateId: 'x', score: 80, rank: 1, selected: true },
        { ...base, candidateId: 'y', score: 70, rank: 2, selected: false },
      ])
    ).toMatchObject({ selectedCandidateId: 'x', score: 80, mainReasons: ['a', 'b', 'c'] })
  })
})
