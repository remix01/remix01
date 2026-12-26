/** Opens the public inquiry form, which lives on the home page (HeroSection). */
export const INQUIRY_FORM_HASH = '#oddaj-povprasevanje'
export const INQUIRY_FORM_HREF = `/${INQUIRY_FORM_HASH}`

const OPEN_EVENT = 'liftgo:open-inquiry'
/** Limit of the description field in the form. */
const MAX_DESCRIPTION = 500

/** What the form starts with. */
export interface InquiryValues {
  description?: string
  /** Name of a category in the database; the inquiry is saved under exactly this name. */
  category?: string
  location?: string
}

/** Opens the form on the current page with these values filled in. */
export function openInquiryForm(values: InquiryValues = {}) {
  const detail: InquiryValues = { ...values, description: values.description?.slice(0, MAX_DESCRIPTION) }
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail }))
}

/** Calls `open` for links to the form and for openInquiryForm(). Returns the clean-up. */
export function onInquiryFormRequest(open: (values: InquiryValues) => void): () => void {
  const fromHash = () => {
    if (window.location.hash !== INQUIRY_FORM_HASH) return
    // Without this a second click on the same link would not change the hash.
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    open({})
  }
  const fromEvent = (event: Event) => open((event as CustomEvent<InquiryValues>).detail)

  fromHash()
  window.addEventListener('hashchange', fromHash)
  window.addEventListener(OPEN_EVENT, fromEvent)
  return () => {
    window.removeEventListener('hashchange', fromHash)
    window.removeEventListener(OPEN_EVENT, fromEvent)
  }
}
