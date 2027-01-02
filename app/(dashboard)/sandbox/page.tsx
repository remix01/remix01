import { notFound } from 'next/navigation'
import { SandboxModule } from '@/components/sandbox/SandboxModule'
import { isAdvancedAIOn } from '@/lib/ai/advanced-flags'

export default function SandboxPage() {
  if (!isAdvancedAIOn('AI_SANDBOX_ENABLED')) notFound()
  return <SandboxModule />
}
