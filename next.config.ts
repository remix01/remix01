import { withSentryConfig } from '@sentry/nextjs';
import type { NextConfig } from 'next'
import { retiredCategoryRedirects } from './lib/categories/retired'

// Build-time fallbacks for environments where secrets are not injected
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost:54321'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'development-anon-key'
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'development-service-role-key'
process.env.QSTASH_CURRENT_SIGNING_KEY ||= 'development-current-signing-key'
process.env.QSTASH_NEXT_SIGNING_KEY ||= 'development-next-signing-key'
process.env.QSTASH_TOKEN ||= 'development-qstash-token'

// MinIO public URL – used at build-time for image remote patterns and CSP.
// Defaults to localhost for local dev; set MINIO_PUBLIC_URL in production.
const MINIO_PUBLIC_URL = process.env.MINIO_PUBLIC_URL || 'http://localhost:9000'
// Extract hostname + optional port for Next.js remotePatterns
function parseHostname(rawUrl: string): { protocol: 'http' | 'https'; hostname: string; port?: string } {
  try {
    const u = new URL(rawUrl)
    return {
      protocol: u.protocol.replace(':', '') as 'http' | 'https',
      hostname: u.hostname,
      port: u.port || undefined,
    }
  } catch {
    return { protocol: 'http', hostname: 'localhost', port: '9000' }
  }
}
const minioHost = parseHostname(MINIO_PUBLIC_URL)

// Cache bust: 2026-03-23

// MinIO origin for CSP – always included; 'self' only covers the app's own
// port so a separate localhost:9000 origin must be listed explicitly.
const minioOrigin = MINIO_PUBLIC_URL.replace(/\/$/, '')

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://maps.googleapis.com https://us.i.posthog.com https://app.posthog.com https://www.googletagmanager.com https://www.google-analytics.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  [
    "img-src 'self' data: blob: https://*.supabase.co https://images.unsplash.com",
    "https://maps.gstatic.com https://maps.googleapis.com https://www.googletagmanager.com",
    minioOrigin,
  ].filter(Boolean).join(' '),
  [
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.stripe.com",
    "https://*.sentry.io https://us.i.posthog.com https://eu.i.posthog.com https://app.posthog.com",
    "https://www.google-analytics.com https://analytics.google.com https://www.googletagmanager.com",
    minioOrigin,
  ].filter(Boolean).join(' '),
  "frame-src 'self' https://js.stripe.com https://hooks.stripe.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const SECURITY_HEADERS = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=(self), payment=(https://js.stripe.com)' },
  { key: 'Content-Security-Policy', value: CSP },
]

const nextConfig: NextConfig = {
  // ═══════════════════════════════════════════════════════════════════════════
  // OUTPUT - STANDALONE FOR DOCKER MULTI-STAGE BUILD
  // ═══════════════════════════════════════════════════════════════════════════
  output: 'standalone',

  // ═══════════════════════════════════════════════════════════════════════════
  // TYPESCRIPT - OOM PREVENTION
  // ═══════════════════════════════════════════════════════════════════════════
  typescript: {
    tsconfigPath: process.env.SKIP_ENV_VALIDATION ? undefined : './tsconfig.json',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // IMAGES - OPTIMIZED
  // ═══════════════════════════════════════════════════════════════════════════
  images: {
    // Podprti formati - AVIF je manjši kot WebP
    formats: ['image/avif', 'image/webp'],
    
    // Dovoli slike iz teh domen
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: '*.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
      {
        protocol: 'https',
        hostname: 'whabaeatixtymbccwigu.supabase.co',
      },
      // MinIO – self-hosted object storage (development + production)
      {
        protocol: minioHost.protocol,
        hostname: minioHost.hostname,
        ...(minioHost.port ? { port: minioHost.port } : {}),
        pathname: '/**',
      },
    ],
    
    // Device sizes za responsive images
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },

  // Native binaries and server-only packages that must never be bundled by
  // Turbopack/webpack. web-push uses Node.js crypto/https internals; bundling
  // it into any client or edge chunk causes "page couldn't load" crashes.
  // All @vscode/ripgrep-* optional platform packages ship a native `rg`
  // binary; list every variant so builds on any architecture stay clean.
  serverExternalPackages: [
    'web-push',
    '@vscode/ripgrep',
    '@vscode/ripgrep-darwin-x64',
    '@vscode/ripgrep-darwin-arm64',
    '@vscode/ripgrep-win32-x64',
    '@vscode/ripgrep-win32-arm64',
    '@vscode/ripgrep-win32-ia32',
    '@vscode/ripgrep-linux-x64',
    '@vscode/ripgrep-linux-arm64',
    '@vscode/ripgrep-linux-arm',
    '@vscode/ripgrep-linux-ppc64',
    '@vscode/ripgrep-linux-riscv64',
    '@vscode/ripgrep-linux-s390x',
    '@vscode/ripgrep-linux-ia32',
  ],

  // ═══════════════════════════════════════════════════════════════════════════
  // EXPERIMENTAL
  // ═══════════════════════════════════════════════════════════════════════════
  experimental: {
    serverActions: {
      bodySizeLimit: '2mb',
    },
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // TURBOPACK
  // ═══════════════════════════════════════════════════════════════════════════
  turbopack: {
    resolveExtensions: ['.tsx', '.ts', '.jsx', '.js'],
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // REDIRECTS
  // ═══════════════════════════════════════════════════════════════════════════
  async redirects() {
    return [
      // Duplicate categories that were merged into another one
      ...retiredCategoryRedirects,
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'www.liftgo.net' }],
        destination: 'https://liftgo.net/:path*',
        permanent: true,
      },
      // Customer route consolidation: legacy /dashboard/stranka routes with
      // confirmed canonical replacements now redirect to flat customer routes.
      {
        source: '/dashboard/stranka',
        destination: '/dashboard',
        permanent: true,
      },
      {
        source: '/dashboard/stranka/povprasevanja',
        destination: '/povprasevanja',
        permanent: true,
      },
      {
        source: '/dashboard/stranka/sporocila',
        destination: '/sporocila',
        permanent: true,
      },
      // Marketplace entity consolidation: legacy public detail route
      // now canonicalized to /dela/:id to reduce duplicate crawl surface.
      {
        source: '/jobs/:id',
        destination: '/dela/:id',
        permanent: true,
      },
      // Craftsmen get this address in emails about new inquiries; the page is in the partner portal.
      {
        source: '/obrtnik/povprasevanja/:id',
        destination: '/partner-dashboard/povprasevanja/:id',
        permanent: false,
      },
      // TODO(route-consolidation): Keep legacy detail/profile routes until
      // canonical parity is confirmed:
      // - /dashboard/stranka/povprasevanja/:id
      // - /dashboard/stranka/profil
      {
        source: '/apple-touch-icon.png',
        destination: '/icons/icon-180x180.png',
        permanent: false,
      },
      {
        source: '/apple-touch-icon-precomposed.png',
        destination: '/icons/icon-180x180.png',
        permanent: false,
      },
      {
        source: '/logo.png',
        destination: '/icons/icon-192x192.png',
        permanent: false,
      },
      {
        source: '/images/og-image.jpg',
        destination: '/icons/icon-512x512.png',
        permanent: false,
      },
      // /post-job/:city was a legacy public entry point for the lead form.
      // Redirect to the canonical lead form with the city pre-filled.
      {
        source: '/post-job/:city',
        destination: '/novo-povprasevanje?city=:city',
        permanent: true,
      },
    ]
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // HEADERS
  // ═══════════════════════════════════════════════════════════════════════════
  async headers() {
    return [
      {
        source: '/favicon.ico',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/apple-touch-icon.png',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/manifest.json',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600' }],
      },
      {
        source: '/_next/image/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/:category/:city',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=60, stale-while-revalidate=120' }],
      },
      {
        source: '/api/(.*)',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: 'https://liftgo.net' },
          { key: 'Access-Control-Allow-Methods', value: 'GET, POST, PUT, DELETE, OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'Content-Type, Authorization' },
        ],
      },
      {
        source: '/(.*)',
        headers: SECURITY_HEADERS,
      },
    ]
  },
}

export default withSentryConfig(nextConfig, {
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options

  org: "liftgo-w5",

  project: "javascript-nextjs",

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Never block deployments because of Sentry auth/project permission issues.
  errorHandler: (error) => {
    console.warn('[Sentry] Non-blocking build warning:', error?.message || error)
  },

  // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  tunnelRoute: "/monitoring",

  webpack: {
    // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
    // See the following for more information:
    // https://docs.sentry.io/product/crons/
    // https://vercel.com/docs/cron-jobs
    automaticVercelMonitors: true,

    // Tree-shaking options for reducing bundle size
    treeshake: {
      // Automatically tree-shake Sentry logger statements to reduce bundle size
      removeDebugLogging: true,
    },
  },
});
