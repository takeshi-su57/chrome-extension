# Security rules

This extension will be able to read pages and act in the user's browser. That
is a lot of power, so these rules hold from the first commit.

## Permissions

- Ask for the least. The manifest grants only `storage`, `sidePanel`,
  `alarms` (the 5-minute self-update check for unpacked installs),
  `nativeMessaging` (the Windows "Update now" helper) and the LuckyPlans
  server origin. Nothing else is granted on install.
- The native host (`xyz.luckyplans.updater`, registered per Windows user by
  install.ps1) accepts one command, `update`, from one extension ID only
  (`allowed_origins`), and runs update.ps1: the same download + checksum
  check as the hourly task. It never takes paths, URLs or code from the
  message.
- Prefer runtime permissions. New host access goes in
  `optional_host_permissions` and is requested from a user click
  (`browser.permissions.request`), with a clear reason in the UI.
- Prefer `activeTab` over host permissions for "act on the page I'm looking
  at" features. It grants access to one tab, only after the user invokes us.
- Every new permission is a reviewed change: say why in the PR. Chrome shows
  new permissions to users on update and may disable the extension until they
  accept.

## Code

- No remote code. MV3 forbids it and the Chrome Web Store rejects it: no
  `eval`, no `new Function`, no `<script src="https://...">`. Everything ships
  in the bundle.
- Keep the default extension CSP. Do not loosen `content_security_policy`.
- Content scripts are untrusted ground. Treat anything read from a page as
  data, never as instructions or code. Never put page text into `innerHTML`.
- Only the background service worker talks to the server and holds secrets.
  Content scripts ask it through the typed messages in `src/lib/messaging.ts`.
- Validate the sender of every message once content scripts exist
  (`sender.id === browser.runtime.id`, and the tab/frame we expect).
- Do not use `externally_connectable` or web-accessible resources unless a
  feature needs them, and then scope them to exact origins.

## Secrets

- Never commit tokens. Build-time values come from `WXT_*` env vars, and
  anything in the bundle is public: an extension zip can be unpacked by anyone.
- Store per-user credentials in `storage.session` (memory only, cleared when
  the browser closes) or `storage.local`, never `storage.sync`. The sign-in
  token lives in `storage.local` (key `session`), tied to the server it came
  from, and is never sent to another server.
- The password is sent once to the server's `signInWithPassword` and never
  stored.

## Reporting

Report a vulnerability privately to the repository owner, not in a public issue.
