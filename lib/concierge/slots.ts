/** Which details of the job are known, which one to ask for next, and with which buttons. */
import type { ConciergeLanguage } from '@/lib/ai/concierge-types'
import { CONCIERGE_SLOT_STEPS, flowText, type FlowOption } from '@/lib/ai/guided-flows'
import {
  ConciergeSlotsSchema,
  type ConciergeAction,
  type ConciergeSlot,
  type ConciergeSlots,
} from '@/lib/ai/structured-output'
import { SLOT_NAMES } from './slot-names'

export interface ServiceCategory {
  slug: string
  name: string
}

/** The widget names at most this many missing details. */
const MAX_MISSING = 3

const steps = CONCIERGE_SLOT_STEPS
const optionsOf = (slot: ConciergeSlot): readonly FlowOption[] => {
  const step = steps.find(({ id }) => id === slot)
  return step && 'options' in step ? step.options : []
}

/** In the order of importance. */
export const missingSlots = (slots: ConciergeSlots): ConciergeSlot[] =>
  steps.map(({ id }) => id).filter((slot) => !slots[slot])

export const canSubmit = (slots: ConciergeSlots) => Boolean(slots.category && slots.description)

/** The value if it is allowed in this slot, otherwise null. */
export function parseSlot(slot: ConciergeSlot, value: string, categories: ServiceCategory[]): ConciergeSlots | null {
  if (slot === 'category' && !categories.some(({ slug }) => slug === value)) return null
  const parsed = ConciergeSlotsSchema.safeParse({ [slot]: value })
  return parsed.success ? parsed.data : null
}

/** Text of a slot for people: a name instead of a slug or a code. */
export function slotText(slot: ConciergeSlot, slots: ConciergeSlots, categories: ServiceCategory[], language: ConciergeLanguage): string {
  const value = slots[slot] ?? ''
  if (slot === 'category') return categories.find(({ slug }) => slug === value)?.name ?? value
  const option = optionsOf(slot).find((item) => item.value === value)
  return option ? flowText(option, language) : value
}

/** The next question and its buttons: chips for a choice, a start of the sentence for free text. */
export function askNext(slots: ConciergeSlots, categories: ServiceCategory[], language: ConciergeLanguage) {
  const missing = missingSlots(slots)
  const step = steps.find(({ id }) => id === missing[0])
  if (!step) return { slot: null, question: '', actions: [] as ConciergeAction[] }

  const chips = optionsOf(step.id)
    .filter(({ value }) => step.id !== 'category' || categories.some(({ slug }) => slug === value))
    .map((option): ConciergeAction => ({ type: 'fill_slot', slot: step.id, label: flowText(option, language), value: option.value }))
  const others = missing.slice(chips.length ? 1 : 0, MAX_MISSING)
  return {
    slot: step.id as ConciergeSlot | null,
    question: flowText(step, language),
    actions: [
      ...chips,
      ...others.map((slot): ConciergeAction => {
        const text = `${SLOT_NAMES[slot][language]}:`
        return { type: 'ask_more', label: text, payload: { text, slot } }
      }),
    ],
  }
}

/** Limit of the description field in the inquiry form. */
const FORM_DESCRIPTION_MAX = 500

/** Values for the inquiry form. The category is the exact name from the database, so that the inquiry reaches its craftsmen. */
export function inquiryValues(slots: ConciergeSlots, categories: ServiceCategory[]) {
  // TODO(Phase 3): separate fields for urgency and budget in HeroFormDialog and `povprasevanja`.
  const extra = (['urgency', 'budget'] as const)
    .filter((slot) => slots[slot])
    // In Slovenian, for the craftsmen.
    .map((slot) => `${SLOT_NAMES[slot].sl}: ${slotText(slot, slots, categories, 'sl')}.`)
    .join(' ')
  const description = (slots.description ?? '').slice(0, FORM_DESCRIPTION_MAX - extra.length - 2)
  const category = categories.find(({ slug }) => slug === slots.category)
  return {
    ...(category ? { category_slug: category.slug, category: category.name } : {}),
    ...(slots.location ? { location: slots.location } : {}),
    description: [description, extra].filter(Boolean).join('\n\n'),
  }
}
