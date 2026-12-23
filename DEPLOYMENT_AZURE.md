# Azure Deployment Guide

This app is ready to deploy as a Dockerized Next.js production build.

## Recommended Azure target

- Azure App Service for Containers
- Azure Container Apps

## Build path

1. Build the image from the `web` folder.
2. Push the image to Azure Container Registry or Docker Hub.
3. Deploy the container to Azure.
4. Set the runtime environment variables listed below.

## Required environment variables

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SERVICE_KEY`
- `DATABASE_URL`
- `SUPABASE_STORAGE_BUCKET_PHOTO_EVIDENCE` if you want a custom evidence bucket name
- `GEMINI_API_KEYS` for a comma-separated server-side Gemini API key pool (keep each key private)
- `GEMINI_MODELS` for a comma-separated primary and fallback model list
- `DEMO_WORKSPACE_EMAIL` and `DEMO_WORKSPACE_PASSWORD` for the workspace opened by the `/demo` entry

The AI server also accepts a single `GEMINI_API_KEY` or `GOOGLE_GEMINI_API_KEY`.
For key rotation, use `GEMINI_API_KEYS`; keys are tried in rotating order, with rejected
credentials skipped. Gemini quotas are project-scoped, so keys from separate projects
can provide separate quota pools; multiple keys from the same project share its quota.
Model fallback skips unavailable models and switches models on service overload.

## Runtime notes

- The app uses `next-pwa`, so the service worker and manifest are already wired.
- The container installs Chromium for print-quality PDF export from generated HTML forms. Keep the Chromium package and `CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium` in the runtime image.
- Closed corrective actions stay in the archive view instead of being deleted.
- The build output is configured as `standalone`, which keeps the container image simpler for Azure.
- **Important:** Azure must run `node server.js` from the **standalone bundle root** (with `public/` and `.next/static/` copied in). If only static HTML is deployed, every `/api/*` route (sign-in, saved forms, workspace) returns **404**.
- GitHub Actions packages `.next/standalone` + static assets into the deploy artifact. App Service startup command should be `npm start` (runs `node server.js`).

## Smoke test checklist

- Log in successfully.
- Open the workspace and confirm cards, settings, and actions load.
- Open the PWA in a browser and verify installability.
- Test offline behavior on a standard route and the offline page.
- Create a corrective action, mark it in progress, then archive it.
