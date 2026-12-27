import { requireAdmin } from '@/lib/admin-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/dashboard/ErrorState'
import Link from 'next/link'

class AgentStatsReadError extends Error {}

async function getAgentStats() {
  // RLS shows these tables only to customers, so read as the service role after the check
  await requireAdmin()
  const db = supabaseAdmin as any

  const results = await Promise.all([
    db
      .from('agent_matches')
      .select('*', { count: 'exact', head: true }),
    db
      .from('agent_matches')
      .select('matches')
      .order('created_at', { ascending: false })
      .limit(100),
    db
      .from('verifications')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'approved'),
    db
      .from('verifications')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'pending'),
    db
      .from('agent_matches')
      .select('id, matches, created_at, povprasevanja(title)')
      .order('created_at', { ascending: false })
      .limit(10),
  ])

  for (const result of results) {
    if (result.error) {
      console.error('[Admin agent] Query failed', { code: result.error.code })
      throw new AgentStatsReadError('Napaka pri branju podatkov')
    }
  }
  const [{count:totalMatches},{data:matchesData},{count:approvedVerifications},{count:pendingVerifications},{data:recentMatches}]=results

  const avgScore =
    matchesData && matchesData.length > 0
      ? Math.round(
          matchesData.reduce((sum: number, m: any) => sum + (m.matches?.[0]?.score || 0), 0) /
            matchesData.length
        )
      : 0

  return {
    totalMatches: totalMatches || 0,
    avgScore,
    approvedVerifications: approvedVerifications || 0,
    pendingVerifications: pendingVerifications || 0,
    // `matches` is ordered, the best craftsman first
    recentMatches: (recentMatches || []).map((m: any) => ({
      ...m,
      top_match_business_name: m.matches?.[0]?.businessName,
      score: m.matches?.[0]?.score ?? 0,
    })),
  }
}

export default async function AdminAgentPage() {
  let stats: Awaited<ReturnType<typeof getAgentStats>>
  try {
    stats = await getAgentStats()
  } catch (error) {
    // Only query failures become this page state; auth/redirect errors propagate.
    if (!(error instanceof AgentStatsReadError)) throw error
    return <ErrorState title="Napaka pri branju podatkov" description="Poskusite znova pozneje." />
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-foreground">AI Agent — Statistike</h1>
        <p className="mt-2 text-muted-foreground">Pregled delovanja LiftGO AI agenta in verifikacij</p>
      </div>

      {/* Stats Cards */}
      <div className="grid gap-4 md:grid-cols-4">
        <Card className="p-6">
          <div className="text-sm font-medium text-muted-foreground">Skupaj matchmaking klicev</div>
          <div className="mt-2 text-3xl font-bold text-foreground">{stats.totalMatches}</div>
        </Card>

        <Card className="p-6">
          <div className="text-sm font-medium text-muted-foreground">Povprečni score</div>
          <div className="mt-2 text-3xl font-bold text-foreground">{stats.avgScore}</div>
          <div className="mt-1 text-xs text-muted-foreground">od 100</div>
        </Card>

        <Card className="p-6">
          <div className="text-sm font-medium text-muted-foreground">Verificirani obrtniki</div>
          <div className="mt-2 text-3xl font-bold text-green-600">{stats.approvedVerifications}</div>
        </Card>

        <Card className="p-6">
          <div className="text-sm font-medium text-muted-foreground">Čakajoče verifikacije</div>
          <div className="mt-2 text-3xl font-bold text-orange-600">{stats.pendingVerifications}</div>
          <Link
            href="/admin/verifikacije"
            className="mt-2 text-xs text-blue-600 hover:underline inline-block"
          >
            Pregled →
          </Link>
        </Card>
      </div>

      {/* Recent Matches Table */}
      <Card className="p-6">
        <h2 className="text-xl font-semibold mb-4">Zadnjih 10 matchmakingov</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <th className="text-left py-3 px-2 font-medium">Povpraševanje</th>
                <th className="text-left py-3 px-2 font-medium">Top Match</th>
                <th className="text-left py-3 px-2 font-medium">Score</th>
                <th className="text-left py-3 px-2 font-medium">Datum</th>
              </tr>
            </thead>
            <tbody>
              {stats.recentMatches.map((match: any) => (
                <tr key={match.id} className="border-b hover:bg-muted/50">
                  <td className="py-3 px-2 truncate max-w-xs">
                    {match.povprasevanja?.title || 'N/A'}
                  </td>
                  <td className="py-3 px-2 truncate max-w-xs">
                    {match.top_match_business_name || 'N/A'}
                  </td>
                  <td className="py-3 px-2">
                    <span
                      className={`inline-block px-2 py-1 rounded text-xs font-semibold ${
                        match.score >= 90
                          ? 'bg-green-100 text-green-800'
                          : match.score >= 70
                            ? 'bg-orange-100 text-orange-800'
                            : 'bg-gray-100 text-gray-800'
                      }`}
                    >
                      {match.score}
                    </span>
                  </td>
                  <td className="py-3 px-2 text-muted-foreground">
                    {new Date(match.created_at).toLocaleDateString('sl-SI')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
