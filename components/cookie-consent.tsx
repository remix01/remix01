"use client"

import { useState, useEffect } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import {
  clearAnalyticsStorage,
  getAnalyticsConsent,
  onOpenCookieSettings,
  saveAnalyticsConsent,
} from "@/lib/analytics-consent"

declare global {
  interface Window {
    gtag: (...args: unknown[]) => void
  }
}

function updateGtagConsent(granted: boolean) {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return
  window.gtag("consent", "update", {
    analytics_storage: granted ? "granted" : "denied",
    ad_storage: "denied",
  })
}

export function CookieConsent() {
  const [showBanner, setShowBanner] = useState(false)
  const [isMounted, setIsMounted] = useState(false)

  useEffect(() => {
    setIsMounted(true)

    const consent = getAnalyticsConsent()
    if (!consent) {
      setShowBanner(true)
    } else if (consent === "accepted") {
      // Vrneči obiskovalec: posodobi GA consent iz shranjenega piškotka
      updateGtagConsent(true)
    }
    // Ostanki izpred uvedbe privolitve ali iz seje, v kateri je bila preklicana
    if (consent !== "accepted") clearAnalyticsStorage()

    return onOpenCookieSettings(() => setShowBanner(true))
  }, [])

  const handleAccept = () => {
    saveAnalyticsConsent("accepted")
    updateGtagConsent(true)
    setShowBanner(false)
  }

  const handleDecline = () => {
    saveAnalyticsConsent("declined")
    updateGtagConsent(false)
    clearAnalyticsStorage()
    setShowBanner(false)
  }

  if (!isMounted || !showBanner) return null

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 border-t bg-background p-4 shadow-lg sm:p-6">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex-1">
            <p className="text-sm text-foreground">
              <strong>Piškotki</strong> — Uporabljamo piškotke za izboljšanje vaše izkušnje.
              Nujni piškotki so potrebni za delovanje strani, ostali pa za analitiko in funkcionalnost.{" "}
              <Link href="/privacy" className="text-primary underline hover:no-underline">
                Preberite več
              </Link>
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={handleDecline}
              className="min-w-[100px]"
            >
              Zavrni
            </Button>
            <Button
              size="sm"
              onClick={handleAccept}
              className="min-w-[100px]"
            >
              Sprejmi
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
