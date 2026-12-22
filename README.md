# Librarium

Librarium is a personal home library app for web, PWA, iOS, and macOS. It keeps a calm shelf view of your books, reading queues, wishlist, notes with photo and PDF attachments, custom covers, and optional cloud sync through Supabase.

<p align="center">
  <img src="docs/screenshots/ios-overview.png" alt="Librarium on iOS Simulator" width="320" />
</p>

## Features

- **Themed shelves**: six default shelves (Business & Startups, Growth & Psychology, Science & Technology, Fiction & Relaxation, Finance, Other) plus custom shelves with rename, delete, and drag ordering.
- **Reading slots and queues**: one Desk slot and one Nightstand slot for active books, with separate numbered queues for each.
- **Wishlist**: a cart view grouped by shelf with swipe actions to move books into the library or remove them.
- **Book details**: title, author, description, shelf, status, and cover image with upload, crop, and automatic fallback covers.
- **Notes and attachments**: plain-text notes per book with image and PDF attachments.
- **Book lookup**: add books from a link or search by title in the browser, with no backend required in cloud mode.
- **Archive**: soft delete books into an archive and restore or permanently remove them later.
- **Optional cloud sync**: Google sign-in through Supabase Auth, state stored per user in Postgres JSONB with Row Level Security, and private Storage for attachments, covers, and avatars.
- **PWA**: installable on iPhone and macOS with offline app shell caching.
- **iOS app**: Capacitor shell with an offline snapshot, native notifications, and Google OAuth deep link support.
- **macOS menu bar app**: SwiftUI `MenuBarExtra` panel with `WKWebView` and a configurable server address.

## Demo seed

On first launch, when `data/library.json` does not exist, Librarium creates a clean demo library with six classic books:

| Book | Shelf | Status |
| --- | --- | --- |
| Designing Data-Intensive Applications | Science & Technology | Desk (reading now) |
| The Pragmatic Programmer | Science & Technology | Queue - Desk #1 |
| Deep Work | Growth & Psychology | Wishlist |
| Sapiens | Science & Technology | Read |
| Dune | Fiction & Relaxation | Nightstand (reading now) |
| Meditations | Growth & Psychology | Queue - Nightstand #1 |

The seed includes short neutral notes and six minimalist SVG covers in `public/covers/`. Delete the `data/` directory to reset back to the demo seed.

## Architecture and stack

- **Web and PWA**: Vite, React 18, TypeScript, Tailwind CSS v4, Lucide icons, and Framer Motion for local transitions. Typography uses system fonts (SF Pro, New York, SF Mono). The UI is in English.
- **Local API**: a lightweight Node HTTP server written in TypeScript (`server/index.ts`, run through `tsx`) on port 3001. It serves the API in development and serves the built SPA from `dist/` in production. Local state is stored as JSON and files in `data/` (or `DATA_DIR`).
- **Cloud sync**: `@supabase/supabase-js` with Google OAuth PKCE, Postgres JSONB table `public.librarium_state` with Row Level Security, and a private Storage bucket `librarium`.
- **iOS**: Capacitor 9 with Swift Package Manager (no CocoaPods) and an offline snapshot built from local data.
- **macOS**: SwiftUI menu bar app built with `xcodegen` and `xcodebuild`.

## Requirements

- Node.js 20 or newer (22 or newer recommended) and npm.
- Optional cloud sync: a Supabase project and a Google Cloud OAuth client. See [SUPABASE_SETUP.md](SUPABASE_SETUP.md).
- iOS: a Mac with Xcode and an Apple ID. See [IOS.md](IOS.md).
- macOS menu bar app: macOS 14 or newer, Xcode, and `xcodegen`. See [macos/README.md](macos/README.md).
- Optional Docker for container deployment.

## Quick start

Install dependencies and start the dev servers:

```bash
npm install
npm run dev
```

Open http://localhost:5173 for the Vite dev server with hot reload. The local API runs at http://localhost:3001 and Vite proxies `/api` requests to it.

To run the production build on one port:

```bash
npm run build
npm start
```

Open http://localhost:3001. The server serves the web app, API, demo covers, manifest, and service worker.

From a phone on the same Wi-Fi network, open `http://<your-mac-ip>:3001` and use **Share -> Add to Home Screen** to install the PWA.

## Optional cloud sync with Supabase

Librarium works without any cloud configuration in local mode. To enable Google sign-in and sync:

1. Follow [SUPABASE_SETUP.md](SUPABASE_SETUP.md) to create a Supabase project, run `supabase/migrations/0001_init.sql`, and configure Google OAuth.
2. Copy `.env.example` to `.env.local` and fill in your project URL and public publishable key:

```dotenv
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your-publishable-key>
```

3. Restart `npm run dev` or rebuild with `npm run build`.

`.env.local` is ignored by git. Use only the public publishable key (or legacy anon key). Row Level Security enforces access on the server. Never commit secrets or privileged keys.

## iOS app

The native app is built from the same web code through Capacitor:

```bash
npm install
npm run dev    # once, to create the demo data seed in data/
npm run build:mobile
open ios/App/App.xcodeproj
```

Pushes to `main` also publish an over-the-air web bundle to GitHub Releases; the app checks it at launch and offers a quick **Update now** reload. See the OTA section in [IOS.md](IOS.md).

Full instructions, signing notes, OAuth deep link setup, and troubleshooting are in [IOS.md](IOS.md).

## macOS menu bar app

Requirements: macOS 14 or newer, Xcode, `xcodegen`, and a running Librarium server (`npm run build && npm start`).

```bash
./macos/build.sh
open ~/Applications/Librarium.app
```

The app uses the bundle identifier `app.librarium.menubar` and connects to `http://localhost:3001` by default. Details are in [macos/README.md](macos/README.md).

## Optional Markdown export

For local use, Librarium can export every book note and a library index as Markdown files:

```bash
MARKDOWN_EXPORT_DIR=/path/to/markdown-notes npm start
```

Then use **Export Markdown** in the app menu or call:

```bash
curl -X POST http://localhost:3001/api/export/markdown
```

The endpoint writes one Markdown file per book plus `_index.md`. It is disabled by default and returns HTTP 503 when `MARKDOWN_EXPORT_DIR` is not set. The legacy alias `BRAIN_BOOKS_DIR` is also accepted. The export writes local files only and never runs git commands.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Run the Vite dev server on port 5173 and the API server on port 3001. |
| `npm run server` | Run only the API server (`tsx server/index.ts`). |
| `npm start` | Run the production server serving `dist/` and the API on one port. |
| `npm run build` | Type-check with `tsc --noEmit` and build the web app into `dist/`. |
| `npm run build:mobile` | Build the mobile snapshot into `dist-mobile/` and sync the iOS project. |
| `npm run preview` | Preview the Vite build with `vite preview`. |
| `npm run test:api` | Run the self-contained API smoke test against the demo seed. |

## Data and backups

Local data lives in `data/` (or `DATA_DIR` when set):

- `library.json`: books, shelves, shelf order, and archive.
- `notes/`: plain-text notes, one `.md` file per book.
- `note-attachments/`: uploaded images and PDF files.
- `covers/`: uploaded custom covers.
- `cover-history.json`: history of uploaded covers.
- `backups/`: backups created before schema migrations.

Copy the entire data directory to back it up. The local server has no authentication; do not expose it to the public internet without additional protection. See [DEPLOY.md](DEPLOY.md) for deployment options.

## Project structure

```text
src/                 React app (components, API client, cloud sync, helpers)
shared/types.ts      Shared domain types, shelves, and queue helpers
server/              Node HTTP API, local store, seed data, covers, lookup, Markdown export
public/              Static PWA assets, icons, manifest, service worker, demo covers
supabase/migrations  SQL schema, RLS policies, and Storage bucket setup
scripts/             Mobile build and API smoke test
ios/                 Capacitor iOS project (Xcode, SPM)
macos/               SwiftUI menu bar app (xcodegen project)
docs/screenshots/    App screenshots used in documentation
AGENTS.md            Step-by-step onboarding for contributors and coding agents
```

## Security and privacy

- Never commit `.env.local` or any secret key. Only `.env.example` with placeholders belongs in git.
- The frontend uses only the public publishable key (or legacy anon key). Keep Row Level Security enabled on all Supabase tables and Storage policies.
- The default local server has no authentication. Run it on a trusted local network or put it behind an authenticated proxy with HTTPS.
- Uploaded files are validated by content type and size: images up to 8 MB and PDF files up to 20 MB.
- Deleting a book moves it to the archive. Permanent deletion removes its notes, attachments, and uploaded cover files.

## Documentation

- [SUPABASE_SETUP.md](SUPABASE_SETUP.md): cloud sync and Google OAuth setup.
- [IOS.md](IOS.md): building and running the iPhone app.
- [macos/README.md](macos/README.md): building and running the macOS menu bar app.
- [DEPLOY.md](DEPLOY.md): local network, Docker, and hosting options.
- [AGENTS.md](AGENTS.md): onboarding and development guide for contributors and agents.

## License

MIT License. See [LICENSE](LICENSE).
