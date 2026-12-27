/**
 * Emails about an inquiry carry its id as a Resend tag. Delivery events bring the tag back, so
 * their log can be tied to the inquiry and deleted with it.
 */
const TAG = 'inquiry_id'
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export const validInquiryId = (value: unknown) => (typeof value === 'string' && UUID.test(value) ? value : null)

/** Spread into `resend.emails.send({ … })`. */
export function inquiryTag(inquiryId: unknown): { tags?: { name: string; value: string }[] } {
  const value = validInquiryId(inquiryId)
  return value ? { tags: [{ name: TAG, value }] } : {}
}

/** Resend sends tags back as an object; older events had a list. */
export function inquiryIdFromTags(tags: unknown): string | null {
  if (Array.isArray(tags)) return validInquiryId(tags.find((tag) => tag?.name === TAG)?.value)
  return validInquiryId((tags as Record<string, unknown> | null | undefined)?.[TAG])
}
