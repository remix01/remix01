'use client'

import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import Link from 'next/link'
import { FileText, Trash2, Upload } from 'lucide-react'
import {
  ALLOWED_CERTIFICATE_MIME_TYPES,
  certificateLabel,
  certificatePath,
  isValidCertificateFile,
  MAX_CERTIFICATES,
} from '@/lib/partner/certificates'
import { deleteFile, uploadFile } from '@/lib/storage'
import { createClient } from '@/lib/supabase/client'

const BUCKET = 'certificates'
const LINK_SECONDS = 60

interface CertificatesProps {
  /** The craftsman whose certificates are shown */
  userId: string
  /** For administrators: only view */
  readOnly?: boolean
}

/** Certificates in the private bucket. Storage rules let only the owner and administrators read them. */
export function Certificates({ userId, readOnly = false }: CertificatesProps) {
  const [names, setNames] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(
    () =>
      createClient()
        .storage.from(BUCKET)
        .list(userId, { sortBy: { column: 'name', order: 'asc' } })
        .then(({ data, error: listError }) => {
          if (listError) {
            console.error('[certificates] List failed:', listError.message)
            setError('Certifikatov ni bilo mogoče prikazati. Osvežite stran.')
          } else {
            setNames(data.map((file) => file.name))
          }
        }),
    [userId],
  )

  useEffect(() => {
    void load()
  }, [load])

  const handleSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target
    const files = Array.from(input.files ?? [])
    if (files.length === 0 || !names) return

    setError('')
    if (names.length + files.length > MAX_CERTIFICATES) {
      setError(`Naložite lahko največ ${MAX_CERTIFICATES} certifikatov.`)
    } else if (!files.every(isValidCertificateFile)) {
      setError('Dovoljene so datoteke PDF, JPG in PNG do 5 MB.')
    } else {
      setBusy(true)
      const failed: string[] = []
      for (const file of files) {
        const { error: uploadError } = await uploadFile(BUCKET, certificatePath(userId, file.name), file, undefined, 0)
        if (uploadError) {
          console.error('[certificates] Upload failed:', uploadError)
          failed.push(file.name)
        }
      }
      if (failed.length > 0) setError(`Ni bilo mogoče naložiti: ${failed.join(', ')}. Poskusite znova.`)
      await load()
      setBusy(false)
    }
    input.value = '' // so that the same file can be chosen again
  }

  const handleOpen = async (name: string) => {
    setError('')
    // Opened before the request: Safari blocks a window opened after it
    const tab = window.open('', '_blank')
    const { data, error: linkError } = await createClient()
      .storage.from(BUCKET)
      .createSignedUrl(`${userId}/${name}`, LINK_SECONDS)
    if (linkError) {
      console.error('[certificates] Link failed:', linkError.message)
      tab?.close()
      setError('Certifikata ni bilo mogoče odpreti. Poskusite znova.')
      return
    }
    if (tab) {
      tab.opener = null
      tab.location.href = data.signedUrl
    } else {
      window.location.assign(data.signedUrl)
    }
  }

  const handleDelete = async (name: string) => {
    if (!confirm(`Izbrišem »${certificateLabel(name)}«?`)) return
    setError('')
    setBusy(true)
    const { error: deleteError } = await deleteFile(BUCKET, `${userId}/${name}`)
    if (deleteError) {
      console.error('[certificates] Delete failed:', deleteError)
      setError('Certifikata ni bilo mogoče izbrisati. Poskusite znova.')
    }
    await load()
    setBusy(false)
  }

  return (
    <div className="space-y-3">
      {names === null && !error && <p className="text-sm text-muted-foreground">Nalagam ...</p>}
      {names?.length === 0 && <p className="text-sm text-muted-foreground">Ni naloženih certifikatov.</p>}
      {names && names.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {names.map((name) => (
            <li key={name} className="flex items-center gap-2 px-3">
              <button
                type="button"
                onClick={() => handleOpen(name)}
                className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left text-sm text-primary hover:underline"
              >
                <FileText className="h-4 w-4 shrink-0" />
                <span className="truncate">{certificateLabel(name)}</span>
              </button>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => handleDelete(name)}
                  disabled={busy}
                  aria-label={`Izbriši ${certificateLabel(name)}`}
                  className="flex h-11 w-11 shrink-0 items-center justify-center text-muted-foreground hover:text-destructive disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <>
          <div className="space-y-2 rounded-lg bg-muted p-3 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">Preden naložite certifikat</p>
            <ul className="list-outside list-disc space-y-1 pl-5">
              <li>Potrebujemo ga, da preverimo vašo usposobljenost in preprečimo zlorabe (naš zakoniti interes).</li>
              <li>Vidite ga samo vi in pooblaščeni skrbniki LiftGO. Ne objavimo ga in ga ne pošiljamo umetni inteligenci.</li>
              <li>Prekrijte osebne podatke, ki niso potrebni, na primer EMŠO, rojstni datum ali domači naslov.</li>
              <li>Hranimo ga med veljavnostjo in sodelovanjem, nato praviloma največ 30 dni. Izbrišete ga lahko kadar koli.</li>
              <li>Obdelavi lahko ugovarjate na info@liftgo.net.</li>
            </ul>
            <Link href="/privacy" target="_blank" className="inline-block text-primary underline">Politika zasebnosti</Link>
          </div>
          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-4 py-2 text-sm hover:bg-muted focus-within:ring-2 focus-within:ring-primary">
            <Upload className="h-4 w-4" />
            {busy ? 'Počakajte ...' : 'Dodaj certifikat'}
            <input
              type="file"
              multiple
              accept={[...ALLOWED_CERTIFICATE_MIME_TYPES].join(',')}
              onChange={handleSelect}
              disabled={busy || names === null}
              className="sr-only"
            />
          </label>
          <p className="text-xs text-muted-foreground">
            PDF, JPG ali PNG do 5 MB, največ {MAX_CERTIFICATES}.
          </p>
        </>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
