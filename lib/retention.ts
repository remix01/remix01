import 'server-only'
import { supabaseAdmin } from '@/lib/supabase-admin'

const BUCKET = 'inquiry-attachments'
const CERTIFICATES = 'certificates'

/** Deletion cannot be undone, so anything but the exact word leaves the job counting only. */
export const isDeletionEnabled = () => process.env.RETENTION_DELETE_ENABLED === 'true'

/**
 * Applies the deadlines of the privacy policy to guest inquiries, unused files and certificates of
 * craftsmen without a profile. Returns counts only: they end up in the log. The rules are in
 * supabase/migrations/20261229160000_retention_safeguards.sql.
 */
export async function runRetention(shouldDelete = isDeletionEnabled()) {
  const { data: report, error } = await supabaseAdmin.rpc('run_inquiry_retention', { p_delete: shouldDelete })
  if (error) throw new Error(`Inquiries: ${error.message}`)

  // After the inquiries, so that their files are no longer in use. A failure here is made good by the next run.
  // Claimed files cannot be attached to an inquiry until they are removed and released.
  const { data: files, error: filesError } = await supabaseAdmin.rpc(shouldDelete ? 'claim_unused_inquiry_files' : 'unused_inquiry_files')
  if (filesError) throw new Error(`Unused files: ${filesError.message}`)

  const names = (files ?? []).map((file) => file.name)
  if (shouldDelete && names.length > 0) {
    try {
      const { error: removeError } = await supabaseAdmin.storage.from(BUCKET).remove(names)
      if (removeError) throw new Error(`Removing files: ${removeError.message}`)
    } finally {
      const { error: releaseError } = await supabaseAdmin.rpc('release_inquiry_file_claims', { p_names: names })
      if (releaseError) console.warn('[retention] Claims not released, they expire in 10 minutes:', releaseError.message)
    }
  }

  const { data: certificates, error: certificatesError } = await supabaseAdmin.rpc('orphaned_certificates')
  if (certificatesError) throw new Error(`Certificates: ${certificatesError.message}`)
  const orphaned = (certificates ?? []).map((file) => file.name)
  if (shouldDelete && orphaned.length > 0) {
    const { error: removeError } = await supabaseAdmin.storage.from(CERTIFICATES).remove(orphaned)
    if (removeError) throw new Error(`Removing certificates: ${removeError.message}`)
  }

  return {
    deleted: shouldDelete,
    ...(report as Record<string, number>),
    unusedFiles: names.length,
    orphanedCertificates: orphaned.length,
  }
}
