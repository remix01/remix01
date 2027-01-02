# Vercel + GCP Advanced Setup (Google Maps, Search, Project)

This guide configures these environment variables on Vercel:

- `GOOGLE_MAPS_API_KEY`
- `GOOGLE_SEARCH_ENGINE_ID`
- `GOOGLE_PROJECT_ID`

## 1) Google Cloud project preparation

1. Open **Google Cloud Console** and create/select your project.
2. Save the **Project ID** (not project name). This is your `GOOGLE_PROJECT_ID`.
3. Enable only the **Geocoding API**. The code uses no other Maps API. Do not start using the Custom
   Search JSON API: Google closes it on 1 January 2027 and nothing in this repository calls it.
4. Create the key for `GOOGLE_MAPS_API_KEY`. The server uses it (`lib/google/geocoding.ts`), so:
   - API restriction: Geocoding API only.
   - **Not** "HTTP referrers": Google refuses such a key for server calls (`REQUEST_DENIED`), and the
     log shows `geocoding_failed` with that reason.
   - "IP addresses" works only with fixed outgoing addresses, which Vercel Functions do not have by default.
     Without them, set a low daily quota for the Geocoding API.
   - A map in the browser would need its own key, restricted to HTTP referrers.

## 2) Programmable Search Engine (CSE)

1. Create a search engine at: https://programmablesearchengine.google.com/
2. Copy **Search engine ID** (`cx`).
3. Use it as `GOOGLE_SEARCH_ENGINE_ID`.

## 3) Add variables in Vercel Dashboard

In Vercel → Project → **Settings** → **Environment Variables**, add:

- `GOOGLE_MAPS_API_KEY`
- `GOOGLE_SEARCH_ENGINE_ID`
- `GOOGLE_PROJECT_ID`

Add each for all needed environments:

- Production
- Preview
- Development

## 4) Add variables with Vercel CLI (optional)

```bash
vercel env add GOOGLE_MAPS_API_KEY production
vercel env add GOOGLE_MAPS_API_KEY preview
vercel env add GOOGLE_MAPS_API_KEY development

vercel env add GOOGLE_SEARCH_ENGINE_ID production
vercel env add GOOGLE_SEARCH_ENGINE_ID preview
vercel env add GOOGLE_SEARCH_ENGINE_ID development

vercel env add GOOGLE_PROJECT_ID production
vercel env add GOOGLE_PROJECT_ID preview
vercel env add GOOGLE_PROJECT_ID development
```

Then pull them locally:

```bash
vercel env pull .env.local
```

## 5) Security checks (required)

- Never commit raw API keys.
- Rotate key immediately if leaked.
- Enforce API restrictions in Google Cloud.
- Use separate keys for dev/staging/prod if possible.

## 6) App-level availability in this repo

The environment mapping is available in `lib/env.ts` as:

- `env.GOOGLE_MAPS_API_KEY`
- `env.GOOGLE_SEARCH_ENGINE_ID`
- `env.GOOGLE_PROJECT_ID`
- `hasAdvancedGoogle()` helper to verify all three are set

## 7) Recommended verification

After deployment, verify with:

```bash
vercel env ls
```

`/api/health` does not report the Google variables. See `docs/GOOGLE_CLOUD_INTEGRATION.md` for the
actual state.
