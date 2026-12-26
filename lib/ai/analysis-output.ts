import { z } from 'zod'

const lines = z.array(z.string()).catch([])
const line = z.string().trim().catch('')

export const inquiryAnalysisSchema = z.object({
  summary: z.array(z.string()).min(1),
  estimatedMaterials: lines,
  estimatedDuration: z.string().min(1).catch('Ni ocene'),
  redFlags: lines,
})

export const offersAnalysisSchema = z.object({
  comparisonTable: z.array(z.record(z.string(), z.unknown())).catch([]),
  highlights: z
    .object({ bestValue: line, fastest: line, highestRated: line })
    .refine((highlights) => Object.values(highlights).some(Boolean)),
  redFlags: lines,
})

/** The analysis in a model reply, or null when there is none worth showing or caching. */
export function parseAnalysis<T extends z.ZodTypeAny>(schema: T, reply: string): z.output<T> | null {
  try {
    const result = schema.safeParse(JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? ''))
    return result.success ? result.data : null
  } catch {
    return null
  }
}
