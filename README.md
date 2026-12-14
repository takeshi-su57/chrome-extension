# LuckyPlans Chrome extension

The LuckyPlans platform in the browser. Later it will be the platform's eyes
(read pages) and hands (act on them). Today it can:

- show which LuckyPlans API server it talks to and whether it answers,
- sign in with email and password (the platform's `signInWithPassword`),
- start a live status stream: the server pushes its status every 5 seconds,
  with a counting index, until you press Stop,
- share the open tabs and the current page with LuckyPlans admins, and let
  them outline, scroll and (when you allow it) click and type on it,
- show you what is done on your page as it happens: a drawn cursor with a
  caption travels to each element at a person's pace before anything is
  clicked or typed,
- record what you do on the shared page (clicks, typed text, chosen options,
  opened addresses, your notes), so a workflow can be learned from it,
- replay one of your own recordings on the shared page, step by step, with
  a check after each step (started from the web app; needs page control),
- run a workflow one of your browser agents learned from several recordings,
  the same way; when a step does not fit the page and you allowed it, the
  workflow analyst suggests another element and you agree with Continue,
- run a workflow you taught one of your agents step by step: the extension
  does one step at a time, shows each, reads the fields you named, and waits
  for your Continue before anything that submits, sends, pays or deletes.

## The side panel

Top to bottom, in the order a person needs it:

1. **Header**: whether the extension reaches LuckyPlans (Connected, Signed
   out, Offline). When the server does not answer, a card says so first.
2. **Your agent is working** (only while something runs, or just ended):
   the step, why it is there, and Continue / Not this one / Stop. The card
   turns amber when it waits for you.
3. **This browser**: one line that says what LuckyPlans may do here (Off;
   can see; Ready), the two switches that decide it, "Share pages" and
   "Allow page control", each with what it does in a line, and a link to the
   agents page of the web app. What exactly is sent is a fold away.
4. **Done on your page**: what was clicked and typed on request.
5. **Show a task by doing it**: recording, folded away until wanted. Telling
   an agent in the web app is the main way to teach it; a recording is the
   other way.
6. **Connection, account and version**: the server, sign-out, updates and
   the live status stream, folded away.

Signed out, it says what the extension is in four lines and offers sign-in.

What sharing, page control, recording and replay send, and what they never do:
[SECURITY.md](SECURITY.md).

Built with [WXT](https://wxt.dev) (Manifest V3), React 19, TypeScript and
Tailwind CSS 4.

## Install on Windows

No admin rights needed. Open **PowerShell** (press <kbd>Win</kbd>, type
`PowerShell`, Enter; a normal window, not "Run as administrator"), paste this
line and press Enter:

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://takeshi-su57.github.io/chrome-extension/install.ps1)))
```

It downloads the latest release to `%LOCALAPPDATA%\LuckyPlans\chrome-extension`,
sets up hourly automatic updates and the **Update now** helper, and copies the
folder path to your clipboard. Then in Chrome:

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
   Leave it on, or Chrome turns the extension off at its first update.
2. Click **Load unpacked**, paste the path from the clipboard, and click
   **Select Folder**.
3. Pin **LuckyPlans** from the puzzle icon, open it and sign in.

Updates then install themselves. Useful PowerShell lines:

```powershell
# Update right now (instead of waiting up to an hour)
Start-ScheduledTask 'LuckyPlans extension update'

# Repair the setup: run the install line above again

# Uninstall (after removing the extension in chrome://extensions)
Unregister-ScheduledTask 'LuckyPlans extension update' -Confirm:$false
Remove-Item -Recurse 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\xyz.luckyplans.updater'
Remove-Item -Recurse "$env:LOCALAPPDATA\LuckyPlans"
```

Troubleshooting and the full guide: [docs/releasing.md](docs/releasing.md).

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
    browser-identity.ts this browser's id and name (one person may share from several)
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
and installed copies update themselves. Windows install: [above](#install-on-windows).
Linux policy setup, the signing key and the details are in
[docs/releasing.md](docs/releasing.md).

CI (`.github/workflows/ci.yml`) runs on every push and PR: typecheck, lint,
format check, unit tests, production zip, and a smoke test that loads the
build into a real Chrome (`npm run test:e2e`).
