'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  PUBLIC_PHONE_LABEL,
  PUBLIC_PHONE_TEXT,
  PUBLIC_PHONE_TEXT_VERSION,
  toInternationalPhone,
} from '@/lib/partner/public-phone'

type Choice = { phone: string | null; chosen_at: string }

/** The last choice, null when there is none yet, undefined when it could not be read */
async function loadChoice(craftsmanId: string): Promise<Choice | null | undefined> {
  const { data, error } = await createClient()
    .from('public_phone_choices')
    .select('phone, chosen_at')
    .eq('craftsman_id', craftsmanId)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) console.error('[public-phone] Load failed:', error.message)
  return error ? undefined : data
}

/** The craftsman decides whether a business number is on the public profile. Off by default. */
export function PublicPhoneSetting({ craftsmanId, className }: { craftsmanId: string; className?: string }) {
  const [saved, setSaved] = useState<Choice | null>(null)
  const [shown, setShown] = useState(false)
  const [phone, setPhone] = useState('')
  const [state, setState] = useState<'loading' | 'ready' | 'saving' | 'unavailable'>('loading')
  const [error, setError] = useState('')

  const showChoice = (choice: Choice | null) => {
    setSaved(choice)
    setShown(Boolean(choice?.phone))
    setPhone(choice?.phone ?? '')
  }

  useEffect(() => {
    let current = true
    loadChoice(craftsmanId).then((choice) => {
      if (!current) return
      if (choice) showChoice(choice)
      setState(choice === undefined ? 'unavailable' : 'ready')
    })
    return () => { current = false }
  }, [craftsmanId])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    const number = shown ? toInternationalPhone(phone) : null
    if (shown && !number) {
      setError('Vpišite veljavno telefonsko številko, na primer 041 123 456.')
      return
    }
    setState('saving')
    const { error: saveError } = await createClient().rpc('set_public_phone', {
      p_phone: number,
      p_text_version: PUBLIC_PHONE_TEXT_VERSION,
    })
    if (saveError) console.error('[public-phone] Save failed:', saveError.message)
    const choice = saveError ? undefined : await loadChoice(craftsmanId)
    if (choice === undefined) setError('Izbire ni bilo mogoče shraniti. Poskusite znova.')
    else showChoice(choice)
    setState('ready')
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Telefon na javnem profilu</CardTitle>
      </CardHeader>
      <CardContent>
        {state === 'loading' && <p className="text-sm text-muted-foreground">Nalagam ...</p>}
        {state === 'unavailable' && <p className="text-sm text-muted-foreground">Nastavitev trenutno ni na voljo.</p>}
        {(state === 'ready' || state === 'saving') && (
          <form onSubmit={save} noValidate className="space-y-4">
            <label className="flex min-h-[44px] cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                checked={shown}
                onChange={(e) => setShown(e.target.checked)}
                aria-describedby="public-phone-text"
                className="h-5 w-5 flex-shrink-0 accent-primary"
              />
              <span className="font-medium">{PUBLIC_PHONE_LABEL}</span>
            </label>
            <p id="public-phone-text" className="text-sm text-muted-foreground">{PUBLIC_PHONE_TEXT}</p>

            {shown && (
              <div>
                <Label htmlFor="publicPhone">Poslovna telefonska številka</Label>
                <Input
                  id="publicPhone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="mt-1"
                />
              </div>
            )}

            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={state === 'saving'} className="w-full">
              {state === 'saving' ? 'Shranjujem...' : 'Shrani izbiro'}
            </Button>
            <p role="status" className="text-sm text-muted-foreground">
              {saved
                ? `Prikaz je ${saved.phone ? 'vklopljen' : 'izklopljen'} od ${new Date(saved.chosen_at).toLocaleString('sl-SI', { dateStyle: 'medium', timeStyle: 'short' })}.`
                : 'Prikaz je izklopljen.'}
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
