export const ALLOWED_CERTIFICATE_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
])

export const MAX_CERTIFICATE_SIZE_BYTES = 5 * 1024 * 1024

export function isValidCertificateFile(file: File): boolean {
  return ALLOWED_CERTIFICATE_MIME_TYPES.has(file.type) && file.size <= MAX_CERTIFICATE_SIZE_BYTES
}


export const MAX_CERTIFICATES = 10

/**
 * Path in the private `certificates` bucket: the owner's folder, then the time and the original name.
 * The folder is the list of certificates; nothing is stored in the database.
 */
export function certificatePath(userId: string, fileName: string, now = Date.now()): string {
  const safe = fileName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .slice(-80)
  return `${userId}/${now}-${safe}`
}

/** The name without the time added by certificatePath */
export function certificateLabel(storedName: string): string {
  return storedName.replace(/^\d+-/, '')
}
