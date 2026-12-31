import { EscrowCases } from '@/components/admin/EscrowCases'
import { requireAdmin } from '@/lib/admin-auth'
import { ESCROW_ADMIN_ROLES } from '@/lib/services/escrowAccess'
import { getEscrowCases } from '@/lib/services/escrowReview'

export default async function AdminDisputesPage() {
  const { role } = await requireAdmin()
  const cases = await getEscrowCases()

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-foreground">Spori</h1>
        <p className="mt-2 text-muted-foreground">Spori in plačila, ki jih je treba ročno pregledati</p>
      </div>

      <EscrowCases cases={cases} canDecide={ESCROW_ADMIN_ROLES.some((allowed) => allowed === role)} />
    </div>
  )
}
