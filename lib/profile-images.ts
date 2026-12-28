'use client'

import { generateFilePath, uploadFile } from './storage'
import { createClient } from './supabase/client'

// Same limits as in supabase/migrations/20261228100000_profile_image_buckets.sql
const MAX_MB = { avatars: 5, portfolio: 10 }
export type ProfileImageBucket = keyof typeof MAX_MB

const TYPES = ['image/jpeg', 'image/png', 'image/webp']
/** For the file input. Naming the types makes an iPhone hand over a JPEG instead of HEIC. */
export const PROFILE_IMAGE_ACCEPT = TYPES.join(',')

/** Uploads a picture to the user's own folder and returns its public link. Throws a message for the user. */
export async function uploadProfileImage(bucket: ProfileImageBucket, userId: string, file: File): Promise<string> {
  if (!TYPES.includes(file.type)) throw new Error('Dovoljene so slike JPG, PNG in WebP.')
  if (file.size > MAX_MB[bucket] * 1024 * 1024) throw new Error(`Slika je prevelika (največ ${MAX_MB[bucket]} MB).`)

  const { url, error } = await uploadFile(bucket, generateFilePath(userId, file.name), file)
  if (!url) {
    console.error('[profile-images] Upload failed:', error)
    throw new Error('Slike ni bilo mogoče naložiti. Poskusite znova.')
  }
  return url
}

/** Deletes pictures that are no longer in use. A failure only leaves a file behind, so it is just logged. */
export async function deleteProfileImages(bucket: ProfileImageBucket, urls: string[]) {
  const paths = urls.map((url) => url.split(`/public/${bucket}/`)[1]).filter(Boolean)
  if (paths.length === 0) return
  const { error } = await createClient().storage.from(bucket).remove(paths)
  if (error) console.error('[profile-images] Delete failed:', error.message)
}
