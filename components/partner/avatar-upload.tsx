'use client'

import { useState, type ChangeEvent } from 'react'
import { Upload } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { deleteProfileImages, PROFILE_IMAGE_ACCEPT, uploadProfileImage } from '@/lib/profile-images'

interface AvatarUploadProps {
  userId: string
  url: string
  onChange: (url: string) => void
}

/** Profile picture. Saved as soon as it is chosen. */
export function AvatarUpload({ userId, url, onChange }: AvatarUploadProps) {
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')

  const handleSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return

    setUploading(true)
    setError('')
    try {
      const newUrl = await uploadProfileImage('avatars', userId, file)
      const { error: saveError } = await createClient().from('profiles').update({ avatar_url: newUrl }).eq('id', userId)
      if (saveError) {
        console.error('[avatar] Save failed:', saveError.message)
        await deleteProfileImages('avatars', [newUrl])
        throw new Error('Slike ni bilo mogoče shraniti. Poskusite znova.')
      }
      onChange(newUrl)
      if (url) await deleteProfileImages('avatars', [url])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Napaka pri nalaganju slike')
    } finally {
      setUploading(false)
      input.value = '' // so that the same picture can be chosen again
    }
  }

  return (
    <div>
      <div className="flex items-center gap-4">
        {url && <img src={url} alt="Profilna slika" className="h-16 w-16 rounded-full object-cover" />}
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-4 py-2 text-sm hover:bg-muted focus-within:ring-2 focus-within:ring-primary">
          <Upload className="h-4 w-4" />
          {uploading ? 'Nalagam ...' : url ? 'Zamenjaj sliko' : 'Naloži sliko'}
          <input type="file" accept={PROFILE_IMAGE_ACCEPT} onChange={handleSelect} disabled={uploading} className="sr-only" />
        </label>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">JPG, PNG ali WebP, največ 5 MB. Slika je javno vidna.</p>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  )
}
