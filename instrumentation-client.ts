// This file configures the initialization of Sentry on the client.
// The added config here will be used whenever a users loads a page in their browser.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import { withoutPaymentSecrets } from "@/lib/observability/payment-secrets";
import { followAnalyticsConsent } from "@/lib/analytics-consent";

const tracesSampleRate = process.env.NODE_ENV === "production" ? 0.05 : 1;
const sentryRelease =
  process.env.NEXT_PUBLIC_SENTRY_RELEASE ?? process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA;

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

  // Add optional integrations for additional features
  integrations: [
    // No floating button: it covered the submit button of the AI concierge on phones.
    Sentry.feedbackIntegration({ autoInject: false }),
  ],

  // Define how likely traces are sampled. In production we keep this low to control cost.
  tracesSampleRate,
  // Enable logs to be sent to Sentry
  enableLogs: true,

  // Replay itself is added below, after the visitor accepts analytics.
  // Define how likely Replay events are sampled.
  // This sets the sample rate to be 10%. You may want this to be 100% while
  // in development and sample at a lower rate in production
  replaysSessionSampleRate: 0.1,

  // Define how likely Replay events are sampled when an error occurs.
  replaysOnErrorSampleRate: 1.0,

  // Avoid sending user PII (Personally Identifiable Information)
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/options/#sendDefaultPii
  sendDefaultPii: false,

  beforeSend: (event) => withoutPaymentSecrets(event),
  beforeSendTransaction: (event) => withoutPaymentSecrets(event),
  beforeSendLog: (log) => withoutPaymentSecrets(log),

  release: sentryRelease,
  initialScope: {
    tags: {
      release: sentryRelease,
    },
  },
});

// Errors are reported for everyone; the screen is recorded only with consent.
followAnalyticsConsent((allowed) => {
  const replay = Sentry.getReplay();
  if (!allowed) void replay?.stop();
  // After a refusal on the same page, recording resumes on the next page load.
  else if (!replay) Sentry.addIntegration(Sentry.replayIntegration());
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;

if (sentryRelease) {
  Sentry.setTag("release", sentryRelease);
}
