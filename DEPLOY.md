# Deploying Librarium

Librarium can run locally on one computer, on a home Mac in a local network, in Docker, or on a host with a persistent disk. Cloud sync with Google sign-in is optional and uses Supabase.

## Option A: local Mac and phone on the same Wi-Fi

This is the simplest setup for personal use.

```bash
npm install
npm run build
npm start
```

Open http://localhost:3001 on the Mac.

To use the app from a phone on the same Wi-Fi:

1. Find your Mac IP address, for example:

```bash
ipconfig getifaddr en0
```

2. On the phone in Safari, open `http://<your-mac-ip>:3001`.
3. Tap **Share -> Add to Home Screen** to install the PWA.

The server listens on port 3001 by default. Change it with `PORT`:

```bash
PORT=3011 npm start
```

To add phone access to Supabase login, add `http://<your-mac-ip>:3001/**` to Supabase Authentication -> URL Configuration -> Redirect URLs.

The local server has no login screen in local mode. Do not expose it to the public internet without authentication and TLS. Use Supabase cloud mode or a reverse proxy with access control if you need remote access.

## Option B: Docker

Build and run the image:

```bash
docker build -t librarium .
docker run --rm -p 3001:3001 -v "$(pwd)/data:/app/data" librarium
```

The application and API are available at http://localhost:3001. Mounting `/app/data` keeps the library JSON, notes, and uploaded files across container restarts.

To enable cloud sync in the image build, provide the Vite environment variables at build time:

```bash
docker build \
  --build-arg VITE_SUPABASE_URL=https://<project-ref>.supabase.co \
  --build-arg VITE_SUPABASE_ANON_KEY=<your-publishable-key> \
  -t librarium .
```

The `Dockerfile` accepts `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as build arguments. Leave them empty to build in local mode.

## Option C: hosting with a persistent disk

A static-only host is not enough for the local backend, because the API stores data on disk in `data/`. Use a host with a persistent volume (for example Fly.io, Render, Railway, or a small VPS).

General steps:

1. Build the app with `npm run build`.
2. Run `npm start` or use the included `Dockerfile`.
3. Mount a persistent disk at `/app/data` (Docker) or set `DATA_DIR` to a persistent path.
4. Set `PORT` if the platform requires it.
5. Add your public origin to Supabase Redirect URLs, for example `https://<your-domain>/**`.
6. Put the app behind HTTPS.

## Option D: iPhone app

See [IOS.md](IOS.md). The app is built with Capacitor and Xcode and is not distributed through this repository.

## Option E: macOS menu bar app

See [macos/README.md](macos/README.md). The app is built locally with Xcode and `xcodegen`.

## Data and backups

All local data lives in `data/` (or the directory configured in `DATA_DIR`):

- `library.json`: books, shelves, shelf order, and archive.
- `notes/`: plain-text notes for each book.
- `note-attachments/`: images and PDF files attached to notes.
- `covers/`: uploaded custom covers.
- `cover-history.json`: uploaded cover history.
- `backups/`: backups created before schema migrations.

To back up, copy the entire data directory while the server is stopped. To reset the local demo library, stop the server, delete `data/`, and start again.

## Optional Markdown export

Set `MARKDOWN_EXPORT_DIR` before starting the server to enable `POST /api/export/markdown`:

```bash
MARKDOWN_EXPORT_DIR=/path/to/markdown-notes npm start
```

The endpoint writes one Markdown file per book plus `_index.md` and returns the list of written files. The legacy alias `BRAIN_BOOKS_DIR` is also accepted. When neither variable is set, the endpoint returns 503 and the UI hides the export action. The export only writes local files and never runs git commands.

## Security checklist

- Never commit `.env.local` or any privileged Supabase key.
- Use only the public publishable key (or legacy anon key) in the frontend. Row Level Security must stay enabled.
- Keep the Supabase Storage bucket private and keep the policies from `supabase/migrations/0001_init.sql`.
- Do not expose a local-mode server to the public internet without authentication and HTTPS.
- Back up `data/` regularly.
