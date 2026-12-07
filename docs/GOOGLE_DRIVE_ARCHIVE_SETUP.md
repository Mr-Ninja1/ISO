# Google Drive PDF backup setup

Google Drive is an optional, workspace-owned destination for submitted PDF files. New PDFs remain in temporary Supabase Storage for at least seven days, then the scheduled job backs them up weekly. After Drive confirms the PDF, the temporary copy is deleted; ISO Pro retains only the submission index and Drive file ID. The file is a normal PDF in the connected Drive and can be opened or downloaded without ISO Pro. The manual backup action can upload queued PDFs immediately. Legacy JSON archives remain readable, but the current backup flow does not create new payload archives.

## Google OAuth configuration

Create a Google OAuth web client and register this exact redirect URI:

```text
https://<app-host>/api/archive/google/callback
```

Set these server environment variables:

```text
GOOGLE_DRIVE_CLIENT_ID=...
GOOGLE_DRIVE_CLIENT_SECRET=...
GOOGLE_DRIVE_REDIRECT_URI=https://<app-host>/api/archive/google/callback
GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY=<base64 for 32 random bytes>
GOOGLE_DRIVE_STATE_SECRET=<long random secret>
NEXT_PUBLIC_APP_URL=https://<app-host>
```

Generate the encryption key with Node: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Keep all secrets server-side. The app requests `drive.file` plus basic email identity; each tenant's Google refresh token is encrypted with AES-256-GCM before it is stored.

Apply `supabase/migrations/20261110090000_google_drive_audit_archive.sql` before enabling the feature. A workspace admin connects Drive under **Settings → Data archive**. The admin can run **Back up queued PDFs now** to bypass the seven-day waiting period. The existing `/api/cron/storage-maintenance` endpoint uses `Authorization: Bearer <CRON_SECRET>`; it checks daily and runs a PDF backup no more than once per week.

Each backup run processes up to 25 queued PDFs per tenant. The Drive file size and MIME type are verified before the database index is updated and the temporary Supabase Storage object is removed. Failed uploads stay queued in Supabase and are retried. Reconnecting is required for ISO Pro to open Drive-hosted PDFs after disconnecting. Do not delete the configured OAuth client or encryption key while Drive connections are active.

The current flow backs up only generated submitted PDFs. It does not archive form payloads, templates, or drafts. Photo evidence already stored as a Supabase Storage object remains there.
