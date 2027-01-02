import { notFound } from 'next/navigation'
import { SandboxModule } from '@/components/sandbox/SandboxModule'
import { isAdvancedAIOn } from '@/lib/ai/advanced-flags'

// Read the flag for each request: a page built while it was off would stay a 404
export const dynamic = 'force-dynamic'

export default function SandboxPage() {
  if (!isAdvancedAIOn('AI_SANDBOX_ENABLED')) notFound()
  return <SandboxModule />
}
