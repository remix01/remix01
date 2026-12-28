import 'server-only'
import { supabaseAdmin } from '@/lib/supabase-admin'

const BUCKET = 'inquiry-attachments'

/** Deletion cannot be undone, so anything but the exact word leaves the job counting only. */
export const isDeletionEnabled = () => process.env.RETENTION_DELETE_ENABLED === 'true'

/**
 * Applies the deadlines of the privacy policy to guest inquiries. Returns counts only: they end up
 * in the log. The rules are in supabase/migrations/20261228080000_inquiry_retention.sql.
 */
export async function runRetention(shouldDelete = isDeletionEnabled()) {
  const { data: report, error } = await supabaseAdmin.rpc('run_inquiry_retention', { p_delete: shouldDelete })
  if (error) throw new Error(`Inquiries: ${error.message}`)

  // After the inquiries, so that their files are no longer in use. A failure here is made good by the next run.
  const { data: files, error: filesError } = await supabaseAdmin.rpc('unused_inquiry_files')
  if (filesError) throw new Error(`Unused files: ${filesError.message}`)

  const names = (files ?? []).map((file) => file.name)
  if (shouldDelete && names.length > 0) {
    const { error: removeError } = await supabaseAdmin.storage.from(BUCKET).remove(names)
    if (removeError) throw new Error(`Removing files: ${removeError.message}`)
  }

  return { deleted: shouldDelete, ...(report as Record<string, number>), unusedFiles: names.length }
}
