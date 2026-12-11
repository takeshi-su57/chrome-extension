# Security rules

This extension will be able to read pages and act in the user's browser. That
is a lot of power, so these rules hold from the first commit.

## Permissions

- Ask for the least. The manifest grants only `storage`, `sidePanel`,
  `alarms` (the 5-minute self-update check for unpacked installs),
  `nativeMessaging` (the Windows "Update now" helper), `scripting` (page
  sharing reads the shared tab's text and element list, and outlines an
  element; it does nothing without host access)
  and the LuckyPlans server origin. Nothing else is granted on install.
- `<all_urls>` is optional host access, requested only when the user turns on
  "Share pages" (see Page sharing below).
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

## Page sharing

- Off by default. The side panel's "Share pages" switch (signed in only) turns
  it on; turning it on first asks Chrome for `<all_urls>`. The switch is kept
  in `storage.local` (`pageSharing`), so sharing resumes after a browser or
  worker restart until the user turns it off.
- Only while the switch is on, every 5 seconds and when tabs or windows
  change, the background sends to the signed-in LuckyPlans server: the open
  tabs of normal windows (title, address, favicon address), and for the
  shared tab a JPEG screenshot of its visible part and its text (`document.body.innerText`, at most 200,000
  characters) and a list of its forms, fields, buttons and links (at most
  400; see "Page elements" below). They are sent only when they changed.
  Nothing is captured or sent while the switch is off.
- The shared tab is the last tab the user switched to, or picked in the web
  app, that is not LuckyPlans itself (`luckyplans.xyz`, or a local build's
  Extension zone): going back to the LuckyPlans tab keeps the page shared
  instead of sharing the zone. Chrome screenshots only the visible tab of a
  window, so a shared tab behind another tab is not captured; the server
  keeps its last capture. Keep LuckyPlans in its own window to see live
  updates.
- Pages Chrome does not let extensions read (`chrome://`, other extensions,
  the Chrome Web Store, `view-source:`, `data:`) and local `file://` pages are
  never captured; only a short reason is sent.
- The server keeps the latest capture for that admin and shows it in the web
  app's Extension zone and to the admin's page assistant chat. Turning the
  switch off (or signing out) sends one final "stopped" message, and the
  server forgets the capture.
- The server can send four commands, for an admin in the web app or for the
  admin's page assistant: "share this tab" (switches to that tab), "pause"
  (turns the switch off), "highlight" (outlines one listed element) and
  "clear highlight". They come over the signed-in WebSocket and, in case that
  is down, are asked for with every publish; each runs once and is answered
  (done, or why not). They are ignored while the switch is off: nobody but
  the user can turn sharing on. An unknown command is refused.
- The text read from the page is data only: it is sent as text, never run or
  rendered as HTML by the extension.

### Page elements and highlighting

- `src/lib/page-dom.ts` runs in the shared tab's top frame (isolated world).
  It lists forms, fields, buttons and links: kind, input type, name or id,
  label, placeholder, the form it belongs to, position and size, and whether
  it is rendered. **Field values are never read**, and hidden inputs are
  skipped (their names are often tokens'). Cross-origin frames and closed
  shadow roots are not listed.
- Each listed element gets a ref (`e12`) that exists only in that page's
  isolated world and dies with the document. "highlight" carries only such a
  ref: the server and the page assistant cannot send a selector, HTML, CSS or
  code, and the extension looks up nothing but refs it issued.
- Highlighting changes three inline style properties of that one element
  (outline, outline offset, box shadow), marks it with
  `data-luckyplans-highlight`, and scrolls it into view. The previous values
  are put back when the outline moves or is cleared. The person at the
  browser sees the outline on their page; so does the next screenshot.
- Nothing is clicked, typed, focused or submitted. There is no command for it.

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
