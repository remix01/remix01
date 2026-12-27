import { Mail, Phone } from 'lucide-react'

interface ContactLinksProps {
  title: string
  email?: string | null
  phone?: string | null
}

/** Contact of the other side of an accepted offer. The caller decides who may see it. */
export function ContactLinks({ title, email, phone }: ContactLinksProps) {
  if (!email && !phone) return null

  return (
    <div className="mt-4 rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-900">
      <p className="mb-2 font-semibold">{title}</p>
      <div className="flex flex-col gap-2">
        {phone && (
          <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-2 underline">
            <Phone className="h-4 w-4 shrink-0" aria-hidden="true" />
            {phone}
          </a>
        )}
        {email && (
          <a href={`mailto:${email}`} className="inline-flex items-center gap-2 break-all underline">
            <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
            {email}
          </a>
        )}
      </div>
    </div>
  )
}
