import Link from 'next/link'
import { Star } from 'lucide-react'
import { SLOT_NAMES } from '@/lib/concierge/slot-names'
import type { ConciergeCard, ConciergeSlot } from '@/lib/ai/structured-output'

const boxClass = 'w-full max-w-full rounded-xl border border-emerald-200 bg-white p-3 text-sm text-slate-900'
const titleClass = 'text-xs font-semibold text-emerald-800'

function Card({ card, language }: { card: ConciergeCard; language: 'sl' | 'en' }) {
  switch (card.type) {
    case 'summary':
      return (
        <section className={boxClass} aria-label={card.title}>
          <p className={titleClass}>{card.title}</p>
          <dl className="mt-2 space-y-1.5">
            {(Object.keys(SLOT_NAMES) as ConciergeSlot[]).filter((slot) => card.slots[slot]).map((slot) => (
              <div key={slot} className="flex gap-2">
                <dt className="w-20 shrink-0 text-slate-500">{SLOT_NAMES[slot][language]}</dt>
                <dd className="min-w-0 break-words">{card.slots[slot]}</dd>
              </div>
            ))}
          </dl>
        </section>
      )
    case 'price':
      return (
        <section className={boxClass} aria-label={card.label}>
          <p className={titleClass}>{card.label}</p>
          <p className="mt-1 text-base font-semibold">
            {card.range_min}–{card.range_max} €/{language === 'sl' ? 'uro' : 'hour'}
          </p>
          <p className="mt-1 text-xs text-slate-600">{card.note}</p>
        </section>
      )
    case 'providers':
      return (
        <section className={boxClass} aria-label={card.title}>
          <p className={titleClass}>{card.title}</p>
          <ul className="mt-1 divide-y divide-slate-100">
            {card.providers.map((provider) => (
              <li key={provider.id}>
                <Link href={`/mojstri/${provider.id}`} className="flex min-h-11 items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="block break-words font-medium">{provider.name}</span>
                    <span className="block break-words text-xs text-slate-500">
                      {[provider.category, provider.city].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-xs text-slate-600">
                    {provider.rating === null ? (
                      language === 'sl' ? 'Še brez ocen' : 'No reviews yet'
                    ) : (
                      <>
                        <Star className="h-3.5 w-3.5 fill-current text-amber-500" aria-hidden />
                        {provider.rating.toFixed(1)}
                      </>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )
  }
}

export function ConciergeCards({ cards, language }: { cards: ConciergeCard[]; language: 'sl' | 'en' }) {
  if (!cards.length) return null
  return (
    <div className="mt-3 space-y-2">
      {cards.map((card) => <Card key={card.type} card={card} language={language} />)}
    </div>
  )
}
