'use server'

import { redirect } from 'next/navigation'
import { getAdminPovprasevanjeDetail } from '@/app/admin/actions'
import { PovprasevanjeEditForm } from '@/components/admin/PovprasevanjeEditForm'

export default async function PovprasevanjeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const data = await getAdminPovprasevanjeDetail((await params).id)
  if (!data) {
    redirect('/admin/povprasevanja')
    return null
  }

  return <PovprasevanjeEditForm data={data} />
}
