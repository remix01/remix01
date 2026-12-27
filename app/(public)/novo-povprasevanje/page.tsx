'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { getActiveCategoriesPublic } from '@/lib/dal/categories'
import { uploadFile, generateFilePath } from '@/lib/storage'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Card } from '@/components/ui/card'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Progress } from '@/components/ui/progress'
import { Checkbox } from '@/components/ui/checkbox'
import { FileUploadZone } from '@/components/file-upload-zone'
import type { Category, UrgencyLevel, PovprasevanjeInsert } from '@/types/marketplace'
import * as LucideIcons from 'lucide-react'
import { Loader2, Sparkles } from 'lucide-react'
import { TaskDescriptionAssistant } from '@/components/agent/TaskDescriptionAssistant'
import { VideoDiagnosisAssistant } from '@/components/agent/VideoDiagnosisAssistant'
import { AgentDialog } from '@/components/agents/AgentDialog'
import { AIConversationalForm } from '@/components/customer/AIConversationalForm'
import { charactersLabel } from '@/lib/characters-label'

// Helper to get icon component from name
function getIconComponent(iconName?: string) {
  if (!iconName) return null
  const iconKey = iconName.charAt(0).toUpperCase() + iconName.slice(1)
  return (LucideIcons as any)[iconKey] || null
}

export default function NovoPoVprasevanjePage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const supabase = createClient()

  // Step state
  const [step, setStep] = useState(1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [user, setUser] = useState<any>(null)
  const [categories, setCategories] = useState<Category[]>([])

  // Form state
  const [selectedCategory, setSelectedCategory] = useState<Category | null>(null)
  const [customCategoryName, setCustomCategoryName] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [urgency, setUrgency] = useState<UrgencyLevel>('normalno')
  const [locationCity, setLocationCity] = useState('')
  const [locationNotes, setLocationNotes] = useState('')
  const [preferredDateFrom, setPreferredDateFrom] = useState('')
  const [preferredDateTo, setPreferredDateTo] = useState('')
  const [budgetUndetermined, setBudgetUndetermined] = useState(true)
  const [budgetMin, setBudgetMin] = useState<number | ''>('')
  const [budgetMax, setBudgetMax] = useState<number | ''>('')
  const [pricingEstimate, setPricingEstimate] = useState<any>(null)
  const [attachmentUrls, setAttachmentUrls] = useState<string[]>([])
  const [uploadError, setUploadError] = useState<string | null>(null)

  // Fetch user and categories on mount.
  // The form is intentionally public — unauthenticated visitors may fill all
  // steps and are only asked to log in when they hit "Oddaj" (submit).
  useEffect(() => {
    const fetchData = async () => {
      const {
        data: { user: currentUser },
      } = await supabase.auth.getUser()
      // No redirect here — auth is checked at submit time.
      setUser(currentUser ?? null)

      if (currentUser) {
        // Pre-fill city from the authenticated user's profile.
        const { data: profileData } = await supabase
          .from('profiles')
          .select('location_city')
          .eq('id', currentUser.id)
          .single()
        const profile = profileData as { location_city: string | null } | null
        if (profile?.location_city) {
          setLocationCity(profile.location_city)
        }

        // Restore draft saved before the login redirect so the user lands
        // back on the step they left with their data intact.
        try {
          const raw = sessionStorage.getItem('novo-povprasevanje-draft')
          if (raw) {
            const draft = JSON.parse(raw)
            sessionStorage.removeItem('novo-povprasevanje-draft')
            if (draft.selectedCategory) setSelectedCategory(draft.selectedCategory)
            if (draft.customCategoryName) setCustomCategoryName(draft.customCategoryName)
            if (draft.title) setTitle(draft.title)
            if (draft.description) setDescription(draft.description)
            if (draft.urgency) setUrgency(draft.urgency)
            if (draft.locationCity) setLocationCity(draft.locationCity)
            if (draft.locationNotes) setLocationNotes(draft.locationNotes)
            if (draft.preferredDateFrom) setPreferredDateFrom(draft.preferredDateFrom)
            if (draft.preferredDateTo) setPreferredDateTo(draft.preferredDateTo)
            setBudgetUndetermined(draft.budgetUndetermined ?? true)
            if (draft.budgetMin !== undefined) setBudgetMin(draft.budgetMin)
            if (draft.budgetMax !== undefined) setBudgetMax(draft.budgetMax)
            if (draft.attachmentUrls) setAttachmentUrls(draft.attachmentUrls)
            setStep(draft.step === 2 ? 2 : 4)
          }
        } catch {}
      }

      // Fetch categories (public data — no auth needed)
      const cats = await getActiveCategoriesPublic()
      setCategories(cats)

      // Pre-select category from hero search (?kategorija=)
      const kategorijaParam = searchParams.get('kategorija')
      if (kategorijaParam) {
        const match = cats.find(
          (c) => c.name.toLowerCase() === kategorijaParam.toLowerCase() ||
                 c.slug.toLowerCase() === kategorijaParam.toLowerCase()
        )
        if (match) setSelectedCategory(match)
      }

      // Pre-fill city from /post-job/:city redirect (?city=)
      const cityParam = searchParams.get('city')
      if (cityParam) {
        setLocationCity((prev) => prev || cityParam)
      }
    }

    fetchData()
  }, [supabase, router, searchParams])

  // Fetch pricing estimate when category or urgency changes
  useEffect(() => {
    if (selectedCategory && step === 4) {
      const fetchPricing = async () => {
        try {
          const response = await fetch(
            `/api/agent/pricing?categorySlug=${selectedCategory.slug}&urgency=${urgency}`
          )
          const data = await response.json()
          setPricingEstimate(data)
        } catch (error) {
          console.error('[v0] Pricing fetch error:', error)
          setPricingEstimate({
            estimate: '25-60 EUR/uro',
            notes: 'Splošna ocena',
          })
        }
      }
      fetchPricing()
    }
  }, [selectedCategory, urgency, step])

  // Validation functions
  const isStep1Valid = selectedCategory !== null || customCategoryName.trim().length >= 2
  const isStep2Valid = title.trim().length > 0 && description.length >= 20
  const isDateRangeValid =
    !preferredDateFrom || !preferredDateTo || new Date(preferredDateFrom) <= new Date(preferredDateTo)
  const isStep3Valid = locationCity.trim().length > 0 && isDateRangeValid
  const isBudgetRangeValid =
    budgetUndetermined ||
    (typeof budgetMin === 'number' &&
      typeof budgetMax === 'number' &&
      budgetMin >= 0 &&
      budgetMax >= 0 &&
      budgetMin <= budgetMax)

  // Handle next step
  const handleNext = () => {
    if (step === 1 && !isStep1Valid) return
    if (step === 2 && !isStep2Valid) return
    if (step === 3 && !isStep3Valid) {
      if (!isDateRangeValid) {
        setError('Datum začetka mora biti enak ali pred datumom konca.')
      }
      return
    }
    if (step < 4) {
      setStep(step + 1)
      setError(null)
    }
  }

  // Handle previous step
  const handlePrevious = () => {
    if (step > 1) {
      setStep(step - 1)
      setError(null)
    }
  }

  // Persist form state so it can be restored after login.
  const saveDraft = () => {
    try {
      sessionStorage.setItem('novo-povprasevanje-draft', JSON.stringify({
        step, selectedCategory, customCategoryName, title, description, urgency,
        locationCity, locationNotes, preferredDateFrom, preferredDateTo,
        budgetUndetermined, budgetMin, budgetMax, attachmentUrls,
      }))
    } catch {}
  }

  // Handle submit
  const handleSubmit = async () => {
    if (!user) {
      saveDraft()
      router.push('/prijava?redirect=/novo-povprasevanje')
      return
    }

    setLoading(true)
    setError(null)

    try {
      if (!isBudgetRangeValid) {
        setError('Proračun ni veljaven. Min. proračun ne sme biti višji od max. proračuna.')
        setLoading(false)
        return
      }

      const payload = {
        category_id: selectedCategory?.id,
        title,
        description,
        urgency,
        location_city: locationCity,
        location_notes: locationNotes || undefined,
        preferred_date_from: preferredDateFrom || undefined,
        preferred_date_to: preferredDateTo || undefined,
        budget_min: !budgetUndetermined && budgetMin ? Number(budgetMin) : undefined,
        budget_max: !budgetUndetermined && budgetMax ? Number(budgetMax) : undefined,
        attachment_urls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
        // Include custom category name if provided
        ...(customCategoryName && { categoryName: customCategoryName }),
      }

      // Call API endpoint
      const response = await fetch('/api/povprasevanje', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      })

      const result = await response.json()

      if (!response.ok) {
        setError(result.error || 'Napaka pri oddaji. Poskusite znova.')
        setLoading(false)
        return
      }

      // Success - redirect to povprasevanja page
      router.push(`/povprasevanja/${result.id}`)
      router.refresh()
    } catch (err: any) {
      console.error('[v0] Error submitting povprasevanje:', err)
      setError(err.message || 'Napaka pri oddaji. Poskusite znova.')
      setLoading(false)
    }
  }

  const urgencyOptions: { value: UrgencyLevel; label: string; subtext: string }[] = [
    { value: 'normalno', label: '🟢 Normalno', subtext: 'V naslednjih dneh' },
    { value: 'kmalu', label: '🟡 Kmalu', subtext: 'Čim prej ta teden' },
    { value: 'nujno', label: '🔴 Nujno', subtext: 'Danes ali jutri' },
  ]

  // Progress bar calculation
  const progressValue = (step / 4) * 100

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 py-8 px-4 sm:px-6">
      <div className="mx-auto max-w-3xl">
        {/* Header */}
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-slate-900 font-dm-sans mb-2">
            Novo povpraševanje
          </h1>
          <p className="text-slate-600">
            {step === 1 && 'Izberite vrsto dela'}
            {step === 2 && 'Opišite delo, ki ga potrebujete'}
            {step === 3 && 'Navedite lokacijo in termin'}
            {step === 4 && 'Preglejte in oddajte povpraševanje'}
          </p>
        </div>

        {/* Progress Bar */}
        <div className="mb-8">
          <Progress value={progressValue} className="h-2" />
          <div className="flex justify-between mt-4">
            {['Kategorija', 'Opis', 'Lokacija', 'Pregled'].map((label, i) => (
              <div
                key={i}
                className={`flex flex-col items-center ${i + 1 === step ? 'text-teal-600' : i + 1 < step ? 'text-teal-600' : 'text-slate-400'}`}
              >
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ${
                    i + 1 === step
                      ? 'bg-teal-600 text-white'
                      : i + 1 < step
                        ? 'bg-teal-100 text-teal-600'
                        : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {i + 1}
                </div>
                <span className="text-xs mt-1 text-center">{label}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Error message */}
        {error && (
          <Card className="mb-6 p-4 bg-red-50 border-red-200">
            <p className="text-sm text-red-800">{error}</p>
          </Card>
        )}

        {/* Step 1: Kategorija */}
        {step === 1 && (
          <div className="space-y-6">
            <div>
              <Label className="text-lg font-semibold mb-4 block">Izberite kategorijo dela</Label>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                {categories.map((cat) => {
                  const IconComponent = getIconComponent(cat.icon_name)
                  const isSelected = selectedCategory?.id === cat.id

                  return (
                    <button
                      key={cat.id}
                      onClick={() => {
                        setSelectedCategory(cat)
                        setCustomCategoryName('')
                      }}
                      className={`p-4 rounded-lg border-2 transition-all flex flex-col items-center gap-2 ${
                        isSelected
                          ? 'border-teal-600 bg-teal-50'
                          : 'border-slate-200 bg-white hover:border-teal-300'
                      }`}
                    >
                      {IconComponent && <IconComponent className="w-6 h-6 text-teal-600" />}
                      <span className="text-xs text-center font-medium">{cat.name}</span>
                      {isSelected && (
                        <span className="absolute top-2 right-2">
                          <span className="inline-block w-5 h-5 bg-teal-600 rounded-full text-white text-xs flex items-center justify-center">
                            ✓
                          </span>
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Custom Category Option */}
            <div className="border-t pt-6">
              <Label className="text-sm font-semibold mb-3 block">
                Ali druge kategorije niste našli?
              </Label>
              <div className="p-4 rounded-lg border-2 border-dashed border-slate-200 bg-slate-50">
                <p className="text-xs text-slate-600 mb-3">
                  Vnesite lastno kategorijo in jo bomo avtomatično ustvarili
                </p>
                <Input
                  value={customCategoryName}
                  onChange={(e) => {
                    setCustomCategoryName(e.target.value)
                    setSelectedCategory(null)
                  }}
                  placeholder="npr. Preurejanje stanovanja"
                  className="text-base"
                />
                <p className="text-xs text-slate-500 mt-2">
                  {customCategoryName.length > 0 && customCategoryName.length < 2
                    ? '❌ Najmanj 2 znaka'
                    : customCategoryName.length > 100
                      ? '❌ Največ 100 znakov'
                      : customCategoryName.length > 0
                        ? `✓ ${customCategoryName.length} znakov`
                        : 'Neobvezno'}
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-8">
              <Button
                onClick={handleNext}
                disabled={!isStep1Valid}
                className="bg-teal-600 hover:bg-teal-700 min-h-[48px]"
              >
                Naprej →
              </Button>
            </div>
          </div>
        )}

        {/* Step 2: Opis dela */}
        {step === 2 && (
          <div className="space-y-6">
            {/* The AI helpers answer signed-in users only */}
            {user ? (
              <>
                <AIConversationalForm
                  onSignedOut={() => setUser(null)}
                  onApply={(parsed) => {
                    if (parsed.title) setTitle(parsed.title)
                    if (parsed.description) setDescription(parsed.description)
                    if (parsed.urgency) setUrgency(parsed.urgency as UrgencyLevel)
                  }}
                />

                <VideoDiagnosisAssistant
                  onSignedOut={() => setUser(null)}
                  onApply={(desc, title, _category, urgencyVal) => {
                    if (desc) setDescription(desc)
                    if (title) setTitle(title)
                    if (urgencyVal) setUrgency(urgencyVal as UrgencyLevel)
                  }}
                />
              </>
            ) : (
              <p className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-slate-700">
                Za pomoč AI pri opisu{' '}
                <Link
                  href="/prijava?redirectTo=/novo-povprasevanje"
                  onClick={saveDraft}
                  className="font-medium text-teal-700 underline"
                >
                  se prijavite
                </Link>
              </p>
            )}

            <div>
              <Label htmlFor="title" className="text-sm font-medium mb-2 block">
                Naslov <span className="text-red-500">*</span>
              </Label>
              <Input
                id="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="npr. Popravilo puščajoče pipe v kuhinji"
                className="text-base"
                required
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <Label htmlFor="description" className="text-sm font-medium">
                  Opis dela <span className="text-red-500">*</span>
                </Label>
                {user && (
                  <AgentDialog
                    agentType="work_description"
                    context={selectedCategory ? { category: selectedCategory.name, currentTitle: title } : undefined}
                    triggerLabel="Pomoč pri opisu"
                    triggerClassName="text-xs text-teal-600 border-teal-200 hover:bg-teal-50 gap-1"
                    initialMessage="Pomagaj mi opisati delo za povpraševanje."
                  />
                )}
              </div>
              <Textarea
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Opišite problem čim bolj natančno. Navedite material, dostop, posebnosti..."
                minLength={20}
                className="min-h-32 text-base"
                required
              />
              <p className="text-xs text-slate-500 mt-1" aria-live="polite">
                {description.length < 20
                  ? `Še ${charactersLabel(20 - description.length)} do minimuma`
                  : `✓ ${charactersLabel(description.length)}`}
              </p>
            </div>

            {/* Task Description Assistant */}
            {user && (
              <TaskDescriptionAssistant
                category={selectedCategory?.name}
                existingDescription={description}
                onSignedOut={() => setUser(null)}
                onApply={(desc, suggestedTitle) => {
                  setDescription(desc)
                  if (suggestedTitle && !title) setTitle(suggestedTitle)
                }}
              />
            )}

            <div>
              <Label className="text-sm font-medium mb-3 block">
                Nujnost <span className="text-red-500">*</span>
              </Label>
              <RadioGroup value={urgency} onValueChange={(v) => setUrgency(v as UrgencyLevel)}>
                <div className="space-y-2">
                  {urgencyOptions.map((opt) => (
                    <div key={opt.value} className="flex items-center space-x-2">
                      <RadioGroupItem value={opt.value} id={`urgency-${opt.value}`} />
                      <label
                        htmlFor={`urgency-${opt.value}`}
                        className="flex-1 cursor-pointer p-3 rounded-lg border border-slate-200 hover:bg-slate-50 flex flex-col"
                      >
                        <span className="font-medium text-sm">{opt.label}</span>
                        <span className="text-xs text-slate-500">{opt.subtext}</span>
                      </label>
                    </div>
                  ))}
                </div>
              </RadioGroup>
            </div>

            <div>
              <FileUploadZone
                accept="image/*,video/*"
                maxFiles={5}
                maxSizeMB={100}
                label="Priložite fotografije ali video problema (neobvezno)"
                sublabel="Slike in videi pomagajo mojstrom pri boljši oceni dela"
                onFilesChange={async (files) => {
                  if (files.length > 0) {
                    setLoading(true)
                    setUploadError(null)
                    const urls: string[] = []
                    try {
                      for (const file of files) {
                        const path = generateFilePath(user?.id || 'unknown', file.name)
                        const { url, error } = await uploadFile('inquiry-attachments', path, file)
                        if (url) {
                          urls.push(url)
                        } else {
                          console.error('[v0] Upload error:', error)
                        }
                      }
                      if (urls.length !== files.length) {
                        setUploadError('Nekaterih datotek ni bilo mogoče naložiti. Poskusite z manjšimi datotekami.')
                      }
                      setAttachmentUrls(urls)
                    } finally {
                      setLoading(false)
                    }
                  }
                }}
              />
              {uploadError && <p className="mt-2 text-sm text-red-600">{uploadError}</p>}
            </div>

            <div className="flex justify-between gap-2 mt-8">
              <Button onClick={handlePrevious} variant="outline" className="min-h-[48px]">
                ← Nazaj
              </Button>
              <Button
                onClick={handleNext}
                disabled={!isStep2Valid}
                className="bg-teal-600 hover:bg-teal-700 min-h-[48px]"
              >
                Naprej →
              </Button>
            </div>
          </div>
        )}

        {/* Step 3: Lokacija in termin */}
        {step === 3 && (
          <div className="space-y-6">
            <div>
              <Label htmlFor="city" className="text-sm font-medium mb-2 block">
                Mesto <span className="text-red-500">*</span>
              </Label>
              <Input
                id="city"
                value={locationCity}
                onChange={(e) => setLocationCity(e.target.value)}
                placeholder="npr. Ljubljana"
                className="text-base"
                required
              />
            </div>

            <div>
              <Label htmlFor="notes" className="text-sm font-medium mb-2 block">
                Napotki za dostop
              </Label>
              <Input
                id="notes"
                value={locationNotes}
                onChange={(e) => setLocationNotes(e.target.value)}
                placeholder="npr. 3. nadstropje, brez dvigala, ozek hodnik"
                className="text-base"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="dateFrom" className="text-sm font-medium mb-2 block">
                  Želeni začetek
                </Label>
                <Input
                  id="dateFrom"
                  type="date"
                  value={preferredDateFrom}
                  onChange={(e) => setPreferredDateFrom(e.target.value)}
                  className="text-base"
                />
              </div>

              <div>
                <Label htmlFor="dateTo" className="text-sm font-medium mb-2 block">
                  Želeni konec
                </Label>
                <Input
                  id="dateTo"
                  type="date"
                  value={preferredDateTo}
                  onChange={(e) => setPreferredDateTo(e.target.value)}
                  className="text-base"
                />
              </div>
            </div>
            {!isDateRangeValid && (
              <p className="text-sm text-red-600">
                Datum začetka mora biti enak ali pred datumom konca.
              </p>
            )}

            <div className="flex justify-between gap-2 mt-8">
              <Button onClick={handlePrevious} variant="outline" className="min-h-[48px]">
                ← Nazaj
              </Button>
              <Button
                onClick={handleNext}
                disabled={!isStep3Valid}
                className="bg-teal-600 hover:bg-teal-700 min-h-[48px]"
              >
                Naprej →
              </Button>
            </div>
          </div>
        )}

        {/* Step 4: Pregled in oddaja */}
        {step === 4 && (
          <div className="space-y-6">
            {/* Summary */}
            <Card className="p-6 bg-white border-slate-200">
              <h3 className="text-lg font-semibold mb-4 text-slate-900">Pregled povpraševanja</h3>
              <div className="space-y-3 text-sm">
                <div className="flex justify-between items-start">
                  <span className="text-slate-600 font-medium">Kategorija:</span>
                  <span className="text-slate-900 font-semibold">{selectedCategory?.name || customCategoryName || 'Ni izbrano'}</span>
                </div>
                <div className="flex justify-between items-start">
                  <span className="text-slate-600 font-medium">Naslov:</span>
                  <span className="text-slate-900 font-semibold text-right">{title}</span>
                </div>
                <div className="flex justify-between items-start">
                  <span className="text-slate-600 font-medium">Opis:</span>
                  <span className="text-slate-900 text-right line-clamp-3 max-w-xs">
                    {description}
                  </span>
                </div>
                <div className="flex justify-between items-start">
                  <span className="text-slate-600 font-medium">Nujnost:</span>
                  <span className="text-slate-900 font-semibold">
                    {urgencyOptions.find((o) => o.value === urgency)?.label}
                  </span>
                </div>
                <div className="flex justify-between items-start">
                  <span className="text-slate-600 font-medium">Lokacija:</span>
                  <span className="text-slate-900 font-semibold text-right">
                    {locationCity}
                    {locationNotes && <div className="text-xs text-slate-500">{locationNotes}</div>}
                  </span>
                </div>
                {(preferredDateFrom || preferredDateTo) && (
                  <div className="flex justify-between items-start">
                    <span className="text-slate-600 font-medium">Termin:</span>
                    <span className="text-slate-900 font-semibold">
                      {preferredDateFrom && <div>{preferredDateFrom}</div>}
                      {preferredDateTo && <div>do {preferredDateTo}</div>}
                    </span>
                  </div>
                )}
              </div>
            </Card>

            {/* Budget section */}
            <Card className="p-6 bg-white border-slate-200">
              <h3 className="text-lg font-semibold mb-4 text-slate-900">Proračun</h3>
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="budgetUndetermined"
                    checked={budgetUndetermined}
                    onCheckedChange={(checked) => setBudgetUndetermined(checked as boolean)}
                  />
                  <label htmlFor="budgetUndetermined" className="text-sm cursor-pointer">
                    Proračun ni določen / po dogovoru
                  </label>
                </div>

                {!budgetUndetermined && (
                  <div className="grid grid-cols-2 gap-4 mt-4">
                    <div>
                      <Label htmlFor="budgetMin" className="text-xs font-medium mb-1 block">
                        Min. proračun (EUR)
                      </Label>
                      <Input
                        id="budgetMin"
                        type="number"
                        min="0"
                        value={budgetMin}
                        onChange={(e) => setBudgetMin(e.target.value ? Number(e.target.value) : '')}
                      />
                    </div>
                    <div>
                      <Label htmlFor="budgetMax" className="text-xs font-medium mb-1 block">
                        Max. proračun (EUR)
                      </Label>
                      <Input
                        id="budgetMax"
                        type="number"
                        min="0"
                        value={budgetMax}
                        onChange={(e) => setBudgetMax(e.target.value ? Number(e.target.value) : '')}
                      />
                    </div>
                  </div>
                )}
                {!isBudgetRangeValid && (
                  <p className="text-sm text-red-600">
                    Vnesite veljaven proračun (min ≤ max in oba zneska sta obvezna).
                  </p>
                )}
              </div>
            </Card>

            {/* Pricing estimate from AI agent */}
            {selectedCategory && (
              <Card className="p-6 bg-blue-50 border-blue-200">
                <h3 className="text-lg font-semibold mb-2 text-blue-900">💡 Okvirna cena</h3>
                <div className="space-y-2">
                  <p className="text-sm font-medium text-blue-900">
                    {typeof pricingEstimate === 'string' 
                      ? pricingEstimate 
                      : pricingEstimate?.estimate || 'Nalagam oceno...'}
                  </p>
                  <p className="text-xs text-blue-700 italic">
                    Ocena AI agenta — dejanska cena se lahko razlikuje glede na specifikacije dela
                  </p>
                </div>
              </Card>
            )}

            <div className="flex justify-between gap-2 mt-8">
              <Button onClick={handlePrevious} variant="outline" className="min-h-[48px]">
                ← Nazaj
              </Button>
              <Button
                onClick={handleSubmit}
                disabled={loading || !isBudgetRangeValid}
                className="bg-teal-600 hover:bg-teal-700 min-h-[48px]"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Oddaja...
                  </>
                ) : user ? (
                  'Oddaj povpraševanje ✓'
                ) : (
                  'Prijava in oddaja →'
                )}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
