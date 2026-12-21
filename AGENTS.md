# AGENTS.md - Librarium contributor and agent guide

This file is the entry point for developers and coding agents working on Librarium. Read it first, then follow the setup steps that match your task. This is a **public open-source repository** - keep every commit, file, doc, and demo seed free of secrets, personal data, private reading lists, local paths, and personal signing or device identifiers.

## Project goal

Librarium is a personal home library app available as a web app, PWA, iOS app, and macOS menu bar app. It aims to feel calm and fast: shelves, queues, wishlist, notes, covers, archive, and optional Supabase cloud sync. Keep the UX polished, the code simple, and the default demo seed clean and neutral.

## Architecture at a glance

- `src/`: React 18 + TypeScript frontend built with Vite and styled with Tailwind CSS v4. UI copy is English.
- `shared/types.ts`: shared domain types (`Book`, `ShelfMeta`, `Library`, queues, shelves, archive) and pure helpers used by both frontend and backend.
- `server/`: Node HTTP API written in TypeScript and run through `tsx`. `server/store.ts` owns local persistence in `data/` (or `DATA_DIR`), `server/seed.ts` owns the demo seed, `server/covers.ts` and `server/index.ts` handle uploads and routes, `server/bookLookup.ts` and `server/openlibrary.ts` implement book lookup, and `server/markdownExport.ts` implements optional Markdown export.
- `public/`: static PWA assets, icons, `manifest.webmanifest`, `sw.js`, and demo SVG covers in `public/covers/` with `manifest.json`.
- `supabase/migrations/0001_init.sql`: Postgres table, RLS policies, trigger, and private Storage bucket policies.
- `ios/`: Capacitor iOS project using Swift Package Manager.
- `macos/`: SwiftUI menu bar app project generated with `xcodegen`.
- `scripts/build-mobile.ts`: builds `dist-mobile/` with an offline snapshot and syncs the iOS project.
- `scripts/smoke-test.mjs`: self-contained API smoke test on the demo seed.

## File map

```text
src/App.tsx                    main app state and layout
src/api.ts                     API client and cloud/local mode selection
src/lib/supabase.ts            Supabase client and auth redirect URL
src/lib/cloud.ts               cloud sync, auth, storage, offline cache
src/lib/cloudRules.ts          pure cloud state helpers
src/lib/bookLookupClient.ts    browser-side book lookup
src/components/                UI components (sheets, cards, menus, forms)
server/index.ts                HTTP server, routing, validation, static files
server/store.ts                JSON store, migrations, notes and backups
server/seed.ts                 six-book demo library and starter notes
server/markdownExport.ts       optional Markdown export
supabase/migrations/0001_init.sql  schema, RLS, storage policies
ios/App/App.xcodeproj          Xcode project (bundle id app.librarium.mobile)
macos/LibrariumMenuBar         SwiftUI menu bar app (bundle id app.librarium.menubar)
```

## Step-by-step setup

### 1. Web and API (required for most tasks)

1. Install Node.js 20 or newer (22 or newer recommended).
2. Install dependencies: `npm install`.
3. Start dev mode: `npm run dev`. The web app runs at http://localhost:5173 and the API at http://localhost:3001.
4. For a production build: `npm run build && npm start`, then open http://localhost:3001.
5. On first launch, the server creates `data/` from the six-book demo seed. Delete `data/` to reset the demo library. Set `DATA_DIR` to use a different data directory.

### 2. Optional Supabase cloud sync

1. Read `SUPABASE_SETUP.md` and complete the Supabase project, SQL migration, Google OAuth client, and redirect URL steps.
2. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` using the public publishable key (or legacy anon key).
3. Restart the dev server. Without `.env.local`, the app runs in local mode.
4. Never commit `.env.local`. Never put privileged keys in the frontend, env files, or git.

### 3. iOS app

1. Install dependencies with `npm install` before opening Xcode (Swift Package Manager links to `node_modules`).
2. Make sure `data/` exists by starting the app once, or run `npm run dev`.
3. Build the mobile bundle: `npm run build:mobile`.
4. Open `ios/App/App.xcodeproj`, select the `App` target, choose your Personal Team under Signing & Capabilities, and run on a device or simulator.
5. Bundle id: `app.librarium.mobile`. Custom URL scheme: `app.librarium.mobile://auth-callback`. If you change it, update `capacitor.config.ts`, `ios/App/App/Info.plist`, `ios/App/App.xcodeproj/project.pbxproj`, `src/lib/supabase.ts`, `src/lib/cloud.ts`, and Supabase Redirect URLs.
6. Full instructions are in `IOS.md`.

### 4. macOS menu bar app

1. Requirements: macOS 14 or newer, Xcode, and `xcodegen` (`brew install xcodegen`).
2. Start the web server: `npm run build && npm start`.
3. Build the app: `./macos/build.sh`.
4. Open `~/Applications/Librarium.app`. Bundle id is `app.librarium.menubar`; the default server address is `http://localhost:3001`, and a custom address can be set from the server menu.
5. Full instructions are in `macos/README.md`.

## Build, test, and verification commands

Run these before finishing a change:

```bash
npm run build        # tsc --noEmit and vite build
npm run test:api     # self-contained API smoke test on a temporary demo DATA_DIR
```

Additional checks depending on the change:

- Frontend or API changes: `npm run build && npm run test:api`.
- Mobile changes: `npm run build:mobile` (requires seeded `data/` and `npm install`).
- macOS changes: `./macos/build.sh` when Xcode and `xcodegen` are available.
- Markdown export changes: start the server with `MARKDOWN_EXPORT_DIR=/tmp/librarium-export`, call `POST /api/export/markdown`, verify files are written, then remove the temporary directory.
- Before committing, check that no secrets, private paths, personal data, or local build artifacts are tracked.

## Local development rules

- Write new UI text, documentation, code comments, commit messages, and package metadata in English.
- Use the existing domain types and helpers from `shared/types.ts`; do not duplicate state logic in components.
- Keep local persistence in `data/` compatible with schema version 3 and its migrations. Never commit `data/`.
- Keep demo seed content neutral and small (six classic books with neutral notes and SVG covers). Do not add personal reading lists or personal notes.
- Keep bundle ids and URLs generic: `app.librarium.mobile`, `app.librarium.menubar`, and `app.librarium.mobile://auth-callback`.
- Use plain hyphens instead of typographic dashes in docs and code.
- Do not add tracking, analytics, remote fonts, or third-party scripts.
- Use small, focused changes that follow the existing component and server style.

## Privacy and security rules

0. This is a **public repository**. Never commit secrets, personal data, private reading lists, local paths, or personal signing or device identifiers.

1. Never commit `.env.local`, environment secrets, API keys, tokens, certificates, or signing profiles.
2. The frontend may use only the public Supabase publishable key (or legacy anon key). Never use or document privileged server-side keys in the app.
3. Keep Row Level Security enabled for all Supabase tables and Storage policies. Users must only access rows and files under their own user id.
4. Do not store personal data in the repository, tests, screenshots, seed data, or documentation.
5. Validate all uploads by content type and size, and reject path traversal in attachment and cover routes.
6. The local server has no authentication. Do not expose it publicly without an authenticated proxy and HTTPS.
7. Remove temporary `data/` directories and test export directories after local verification unless you intentionally keep local data.

## Definition of done

- The relevant build command succeeds: `npm run build` for web/API changes.
- `npm run test:api` passes with 0 failures.
- No secrets, personal data, or local artifacts are staged or committed.
- Documentation is updated when behavior, setup steps, environment variables, or routes change.
- New API behavior is covered by `scripts/smoke-test.mjs` when practical.
