# Security rules

This extension will be able to read pages and act in the user's browser. That
is a lot of power, so these rules hold from the first commit.

## Permissions

- Ask for the least. The manifest grants only `storage`, `sidePanel`,
  `alarms` (the 5-minute self-update check for unpacked installs),
  `nativeMessaging` (the Windows "Update now" helper), `scripting` (page
  sharing reads the shared tab's text and element list, outlines an element
  and, with "Allow page control" on, clicks and types; it does nothing
  without host access)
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
- The server can send commands, for an admin in the web app or for the
  admin's page assistant. They come over the signed-in WebSocket and, in case
  that is down, are asked for with every publish. Each runs once (ids are
  kept across a worker restart), one at a time, and is answered (done, or why
  not). A command made more than a minute ago is not run. An unknown command
  is refused. All are ignored while the switch is off: nobody but the user can
  turn sharing on.
  - **Looking** (while sharing is on): "share this tab", "pause", "highlight",
    "clear highlight", "scroll".
  - **Acting** (only while "Allow page control" is on too; see Page control
    below): "click", "type", "select", "press".
- The text read from the page is data only: it is sent as text, never run or
  rendered as HTML by the extension.

### Page elements and highlighting

- `src/lib/page-agent.ts` is the only code that runs in a shared page. The
  background injects the built `page-agent.js` into the shared tab's top frame
  (isolated world: the page's own scripts cannot see or call it) before each
  capture and command.
- It lists forms, fields, buttons and links: kind, input type, name or id,
  label, placeholder, the form it belongs to, position and size, and whether
  it is rendered and enabled. **Field values are never sent**, and hidden
  inputs are skipped (their names are often tokens'). Cross-origin frames and
  closed shadow roots are not listed.
- Each listed element gets a ref (`e12`) that exists only in that page's
  isolated world. Each document gets a random page id, sent with the capture;
  a command made for another document (the page reloaded) is refused.
- A command names its element in one of three ways, and no other: a ref the
  agent issued, a point of the viewport (as picked on the screenshot; refused
  if the page scrolled since), or text the page shows (refused unless exactly
  one place shows it). **The server and the page assistant cannot send a
  selector, HTML, CSS or code.**
- Highlighting changes three inline style properties of that one element
  (outline, outline offset, box shadow), marks it with
  `data-luckyplans-highlight`, and scrolls it into view. The previous values
  are put back when the outline moves or is cleared.

### Page control (click, type, select, press)

Clicking and typing in someone's browser is the most this extension can do,
so every layer has its own check.

- **Consent.** A second switch, "Allow page control", off by default, shown
  only while sharing is on. Only the person at the browser can turn it on
  (stored in `storage.local` as `pageControl`); it is turned off whenever
  sharing stops, including an admin's "pause". The server is told whether it
  is on, and refuses control commands while it is off; the extension checks
  again, and so does the page agent.
- **Who can ask.** Admins, through the web app. The page assistant reads
  pages written by strangers, so it cannot act: it can only _suggest_ a click,
  text, selection or key press, which an admin confirms with a button showing
  exactly what will be done. That is enforced by the server (be
  `docs/browser-share.md`), not by this extension.
- **What is never done**, whatever the server sends:
  - nothing is typed into a password field, a field whose `autocomplete` is a
    card, password or one-time-code token, or a field whose name, id, label
    or placeholder reads like a secret (password, seed, recovery, private
    key, CVV, card number, OTP, PIN);
  - text that looks like a private key (64 hex characters) or a recovery
    phrase (12 to 24 short lowercase words) is not typed anywhere;
  - hidden, disabled and read-only elements are not acted on, nor one that
    something else covers (a dialog on top), nor one whose label is no longer
    the one the request was made for (a button that now says "Confirm
    payment");
  - file inputs, and keys other than Enter, Escape and the arrows;
  - more than 20 actions in a minute.
- **How.** Scripted DOM events and the page's own editor
  (`execCommand('insertText')`, falling back to setting the value and firing
  `input`/`change`). No `debugger` permission: the events are not "trusted",
  so a site that insists on real input ignores them. Wallet extensions'
  pop-ups are other extensions' pages, which Chrome does not let this one
  touch: a transaction can be prepared on a page but not signed.
- **Seen and recorded.** Each action shows a notice on the page for a few
  seconds ("LuckyPlans · Clicked “Create account”"), outlines the element,
  and is listed in the side panel ("Done on your page", last 20, memory only).
  Typed text is never written to the notice, the log or the answer to the
  server: only its length.
- Nothing navigates, opens, downloads or uploads by command. A click can
  follow a link, as a person's would.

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
