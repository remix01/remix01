'use client'

import { useEffect, useState } from 'react'
import { MapPin } from 'lucide-react'
import { Card } from '@/components/ui/card'
import type { ExternalProvider } from '@/lib/external-providers/find'

/**
 * Separate group below the partners. Renders nothing while loading, when switched off, on an error
 * or when enough partners match, so the page around it never changes.
 */
export function ExternalProviders({ categoryId, city }: { categoryId?: string | null; city?: string | null }) {
  const query = categoryId && city?.trim() ? new URLSearchParams({ categoryId, city }).toString() : null
  const [answer, setAnswer] = useState<{ query: string; providers: ExternalProvider[] } | null>(null)

  useEffect(() => {
    if (!query) return
    const controller = new AbortController()
    fetch(`/api/v1/external-providers?${query}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => setAnswer({ query, providers: data?.providers ?? [] }))
      .catch(() => {})
    return () => controller.abort()
  }, [query])

  // An answer to an earlier search is not shown under the new one
  return <ExternalProviderList providers={answer && answer.query === query ? answer.providers : []} />
}

export function ExternalProviderList({ providers }: { providers: ExternalProvider[] }) {
  if (providers.length === 0) return null

  return (
    <section aria-labelledby="external-providers-title" className="mt-8">
      <h2 id="external-providers-title" className="text-lg font-semibold text-foreground">
        Drugi izvajalci iz javnega registra
      </h2>
      <p className="mt-1 mb-4 text-sm text-muted-foreground">
        Ta podjetja niso partnerji LiftGO. Nismo jih preverili in prek LiftGO ne prejemajo povpraševanj.
      </p>
      <ul className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {providers.map((provider) => (
          <li key={provider.registrationNumber}>
            <Card className="h-full p-4">
              <h3 className="font-semibold text-foreground">{provider.businessName}</h3>
              <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
                <MapPin className="h-4 w-4" aria-hidden />
                {provider.city}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Matična številka {provider.registrationNumber} · SKD {provider.skdCode}
                <br />
                Vir:{' '}
                <a href={provider.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">
                  {provider.source}
                </a>{' '}
                (
                <a href="https://creativecommons.org/licenses/by/4.0/deed.sl" target="_blank" rel="noopener noreferrer" className="underline">
                  CC BY 4.0
                </a>
                , prirejeno), preverjeno {new Date(provider.checkedAt).toLocaleDateString('sl-SI')}
              </p>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  )
}
