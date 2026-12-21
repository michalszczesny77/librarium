# Supabase and Google login setup

This guide walks through enabling optional cloud sync for Librarium. It takes about 15 to 20 minutes and requires a Supabase account and a Google account for the OAuth consent screen.

Librarium works without Supabase in local mode. Cloud sync adds Google sign-in, a synced library across devices, and private file storage for note attachments, custom covers, and avatars.

## What you need

- A Supabase project.
- A Google Cloud project with an OAuth client for web.
- A local checkout of this repository.
- Node.js 20 or newer and npm.

## Step 1: Create the Supabase project

1. Sign in at https://supabase.com/dashboard.
2. Click **New project**, choose an organization, enter a name and a strong database password, and pick a region close to you.
3. Wait until the project is ready.
4. Open **Project Settings -> General** and note the **Project ref** (for example `abcdefghijklmnop`). It is also visible in the dashboard URL: `https://supabase.com/dashboard/project/<project-ref>`.
5. Open **Project Settings -> API Keys / Connect** and note the **Project URL** (`https://<project-ref>.supabase.co`) and the **Publishable key** (or the legacy anon key).

The publishable key is designed for browser use. Access is controlled by Row Level Security. Never put a privileged server-side key in the frontend, `.env.local`, or this repository.

## Step 2: Run the SQL migration

1. Open **SQL Editor** in the Supabase dashboard.
2. Click **New query**.
3. Copy the contents of `supabase/migrations/0001_init.sql` and run it.
4. The script is idempotent. Running it again is safe.

It creates:

- `public.librarium_state`: one JSONB row per signed-in user, with Row Level Security policies that restrict each user to their own row.
- `updated_at` maintenance trigger.
- A private Storage bucket named `librarium` with policies that restrict each user to the folder named after their user id.

## Step 3: Configure local environment variables

In the repository root, copy `.env.example` to `.env.local`:

```bash
cp .env.example .env.local
```

Fill in:

```dotenv
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your-publishable-key>
```

`.env.local` is ignored by git. Never commit it. Use only the public publishable key (or the legacy anon key). Vite exposes only variables prefixed with `VITE_` to the frontend, and Row Level Security controls access on the server side.

Restart the dev server after changing `.env.local`.

## Step 4: Create a Google Cloud OAuth client

1. Open https://console.cloud.google.com and select or create a project.
2. Open **APIs & Services -> OAuth consent screen** (or **Google Auth Platform -> Branding**).
3. Choose **External** audience type.
4. Fill in the app name (`Librarium`), a support email, and a developer contact email.
5. Save the consent screen.
6. If the app is in **Testing** mode, add your own Google account email under **Test users**. Without this, Google blocks sign-in with an access blocked message.
7. Open **APIs & Services -> Credentials -> Create Credentials -> OAuth client ID**.
8. Choose **Web application** and name it `Librarium Web`.
9. Add **Authorized redirect URI**:

```text
https://<project-ref>.supabase.co/auth/v1/callback
```

10. Create the client and copy the **Client ID** and **Client Secret**. Keep the secret in your password manager and the Supabase dashboard only. Do not add it to `.env.local` or the repository.

## Step 5: Enable Google in Supabase

1. Open **Authentication -> Providers -> Google** in Supabase.
2. Enable the provider.
3. Paste the Google **Client ID** and **Client Secret**.
4. Save the provider settings.

## Step 6: Configure redirect URLs in Supabase

Open **Authentication -> URL Configuration**.

Set **Site URL** to:

```text
http://localhost:5173
```

Add the following entries to **Redirect URLs**:

```text
http://localhost:5173/**
http://localhost:3001/**
capacitor://localhost/**
app.librarium.mobile://auth-callback
```

Notes:

- `http://localhost:5173/**` is the Vite dev server.
- `http://localhost:3001/**` is the production build served by `npm start` and the macOS menu bar app.
- `capacitor://localhost/**` allows the iOS WebView origin to complete OAuth.
- `app.librarium.mobile://auth-callback` is the custom URL scheme registered in `ios/App/App/Info.plist`. If you change the bundle id in `capacitor.config.ts`, `ios/App/App/Info.plist`, `ios/App/App.xcodeproj/project.pbxproj`, `src/lib/supabase.ts`, and `src/lib/cloud.ts`, update this URL to match your new scheme.
- For LAN testing on a phone, add `http://<your-mac-lan-ip>:3001/**` with your own IP address.

## Step 7: Verify

1. Start the dev server:

```bash
npm run dev
```

2. Open http://localhost:5173.
3. Click **Sign in with Google** and complete the OAuth flow.
4. The email address should appear in the account sheet.
5. Add or edit a book and verify that the state persists after a reload.
6. Upload a photo to a note and verify that the attachment loads through a signed URL.

You can also verify the API health endpoint:

```bash
curl http://localhost:3001/api/health
```

Expected response:

```json
{"ok":true}
```

## Step 8: Where each value belongs

| Value | Location |
| --- | --- |
| Project URL | `.env.local` -> `VITE_SUPABASE_URL` |
| Publishable key (or legacy anon key) | `.env.local` -> `VITE_SUPABASE_ANON_KEY` |
| Google Client ID | Supabase Dashboard -> Authentication -> Providers -> Google |
| Google Client Secret | Supabase Dashboard and password manager only |
| Database password | Password manager only; the app does not use it |
| Privileged API keys | Never in the frontend, `.env.local`, or git |

## Troubleshooting

- **Google shows `Error 400: redirect_uri_mismatch`**: the Authorized redirect URI in Google Cloud must exactly match `https://<project-ref>.supabase.co/auth/v1/callback` (no trailing slash, HTTPS).
- **Google blocks sign-in with an access blocked message**: the account is not on the Test users list in Google Cloud, or the OAuth app is not published. Add the account as a test user or publish the OAuth app.
- **Sign-in returns to the wrong URL**: check Site URL and Redirect URLs in Supabase, and make sure the origin you opened is listed.
- **Sign-in works but logs out after about 7 days**: a Google OAuth app in Testing mode issues refresh tokens that expire after 7 days. Publish the app in Google Cloud to switch to production, or sign in again.
- **`permission denied for table librarium_state`**: rerun `supabase/migrations/0001_init.sql` in the SQL Editor, and make sure `.env.local` contains the publishable key rather than a privileged key.
- **Uploads fail**: check that the `librarium` bucket exists and that the storage policies from `0001_init.sql` were created.
- **Deep link does not return to iOS**: verify the `app.librarium.mobile://auth-callback` entry in Supabase Redirect URLs and rebuild the mobile bundle with `npm run build:mobile`.

## Free tier notes

The Supabase free tier is sufficient for personal use: one project, a small Postgres database, authentication, and a limited amount of file storage. Check the current limits on the Supabase pricing page before storing large PDF attachments.
