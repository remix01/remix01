'use client'

import { useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'

export interface GalleryProject {
  title: string
  description?: string | null
  category?: string | null
  completed_at?: string | null
  location_city?: string | null
  image_urls: string[] | null
}

interface ProjectGalleryProps {
  project: GalleryProject
  className?: string
  /** The card that opens the gallery */
  children: ReactNode
}

/** Opens one portfolio project with all its pictures. */
export function ProjectGallery({ project, className, children }: ProjectGalleryProps) {
  const [index, setIndex] = useState(0)
  const images = project.image_urls ?? []
  const step = (by: number) => setIndex((current) => (current + by + images.length) % images.length)
  const details = [
    project.category,
    project.location_city,
    project.completed_at && String(new Date(project.completed_at).getFullYear()),
  ].filter(Boolean)

  return (
    <Dialog onOpenChange={(open) => open && setIndex(0)}>
      <DialogTrigger
        className={className}
        aria-label={`${project.title}: odpri projekt${images.length > 1 ? `, slik: ${images.length}` : ''}`}
      >
        {children}
      </DialogTrigger>
      <DialogContent
        className="max-h-[90dvh] max-w-3xl overflow-y-auto"
        onKeyDown={(e) => {
          if (images.length < 2) return
          if (e.key === 'ArrowLeft') step(-1)
          if (e.key === 'ArrowRight') step(1)
        }}
      >
        <DialogTitle className="pr-8">{project.title}</DialogTitle>
        {images.length > 0 && (
          <div>
            <img
              src={images[index]}
              alt={`${project.title}, slika ${index + 1} od ${images.length}`}
              className="h-[55dvh] w-full rounded-md bg-muted object-contain"
            />
            {images.length > 1 && (
              <div className="mt-3 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => step(-1)}
                  aria-label="Prejšnja slika"
                  className="flex h-11 w-11 items-center justify-center rounded-full border hover:bg-muted"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <span aria-live="polite" className="text-sm text-muted-foreground">
                  {index + 1} / {images.length}
                </span>
                <button
                  type="button"
                  onClick={() => step(1)}
                  aria-label="Naslednja slika"
                  className="flex h-11 w-11 items-center justify-center rounded-full border hover:bg-muted"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
            )}
          </div>
        )}
        {details.length > 0 && <p className="text-sm text-muted-foreground">{details.join(' · ')}</p>}
        <DialogDescription className={project.description ? 'whitespace-pre-line text-foreground' : 'sr-only'}>
          {project.description || 'Slike projekta'}
        </DialogDescription>
      </DialogContent>
    </Dialog>
  )
}

/** Tells on the card that the project has more than the cover picture. */
export function PictureCount({ project }: { project: GalleryProject }) {
  const count = project.image_urls?.length ?? 0
  if (count < 2) return null
  return (
    <span className="absolute bottom-2 right-2 rounded-full bg-black/70 px-2 py-1 text-xs text-white">1 / {count}</span>
  )
}
