# LuckyPlans Chrome extension

The LuckyPlans platform in the browser. Later it will be the platform's eyes
(read pages) and hands (act on them). Today it can:

- show which LuckyPlans API server it talks to and whether it answers,
- sign in with email and password (the platform's `signInWithPassword`),
- start a live status stream: the server pushes its status every 5 seconds,
  with a counting index, until you press Stop.

Built with [WXT](https://wxt.dev) (Manifest V3), React 19, TypeScript and
Tailwind CSS 4.

## Getting started

Needs Node 24 or later (`.nvmrc` pins 26).

```bash
npm install
npm run dev
```

`npm run dev` opens a separate Chrome profile with the extension loaded and
reloads it when files change. Click the toolbar icon to open the side panel.

To load a build into your everyday Chrome:

```bash
npm run build
```

Then open `chrome://extensions`, turn on Developer mode, click **Load
unpacked**, and pick `.output/chrome-mv3`.

## Scripts

| Script           | What it does                                           |
| ---------------- | ------------------------------------------------------ |
| `npm run dev`    | Dev build with hot reload in a separate Chrome profile |
| `npm run build`  | Production build into `.output/chrome-mv3`             |
| `npm run zip`    | Production zip for the Chrome Web Store                |
| `npm run check`  | Typecheck, lint, format check and tests (what CI runs) |
| `npm test`       | Unit tests (Vitest, with WXT's in-memory `browser`)    |
| `npm run format` | Format everything with Prettier                        |

## Layout

```
src/
  entrypoints/          one folder or file per extension context (WXT reads this)
    background.ts       service worker: message handlers, server calls
    sidepanel/          main UI, opened from the toolbar icon
    options/            settings page
  lib/
    messaging.ts        typed message protocol between contexts
    api.ts              GraphQL calls to the LuckyPlans API (sign-in, subscription)
    session.ts          the signed-in session (token) in storage.local
    status-stream.ts    WebSocket subscription to the server's status feed
    stream-protocol.ts  messages on the side panel <-> background stream port
    settings.ts         typed storage items (server URL) and validation
    ping.ts             server reachability check
  components/           shared React components
  assets/               icon (source for all icon sizes) and Tailwind CSS
wxt.config.ts           manifest, permissions, build config
```

The manifest is generated from `wxt.config.ts` and the entrypoints. Do not
add a `manifest.json` by hand.

## How it fits together

- **Background service worker** owns server calls and, later, any secrets.
  Chrome stops it when idle, so it keeps no state in memory: settings live in
  `chrome.storage`, and listeners are registered at the top level.
- **UI pages** (side panel, options) and, later, **content scripts** never
  call the server themselves. They send typed messages to the background
  (`sendMessage('pingServer')`). New messages are declared in
  `src/lib/messaging.ts` first.
- **Two-way link** is a GraphQL subscription over WebSocket (`graphql-ws`),
  the same transport fe uses. The side panel opens a runtime Port to the
  background and sends `start` / `stop`; the background opens the socket with
  the session token and forwards each server update back over the port.
  Closing the panel stops the stream. Chrome 116+ keeps the service worker
  alive while the socket is exchanging messages.
- **Sign-in**: the token is stored per server in `storage.local` and only
  the background reads it. Changing the server URL means signing in again.
- **Settings** are typed storage items (`src/lib/settings.ts`), not raw
  `chrome.storage` calls.

## Configuration

Copy `.env.example` to `.env` to change the default server URL baked into a
build (`WXT_DEFAULT_SERVER_URL`). Users can change it on the settings page;
pointing at another server asks for that host permission at that moment.

## Adding the "eyes and hands"

When page reading or actions come, add them in this order:

1. A message in `src/lib/messaging.ts` for the new capability.
2. A content script in `src/entrypoints/<name>.content.ts`. Prefer
   registering it at runtime with `activeTab` / `scripting` over a static
   `matches` list, so nothing runs on pages the user did not choose.
3. The permission it needs, justified in the PR (see [SECURITY.md](SECURITY.md)).

## Releasing

Releases are automatic and self-hosted (no Chrome Web Store): every merge to
main bumps the version, builds, tests, signs and publishes the update site,
and installed copies update themselves. **Install on Windows** (one PowerShell
line, then Load unpacked), Linux policy setup, the signing key and the details
are in [docs/releasing.md](docs/releasing.md).

CI (`.github/workflows/ci.yml`) runs on every push and PR: typecheck, lint,
format check, unit tests, production zip, and a smoke test that loads the
build into a real Chrome (`npm run test:e2e`).
