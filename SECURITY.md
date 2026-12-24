# Security rules

This extension will be able to read pages and act in the user's browser. That
is a lot of power, so these rules hold from the first commit.

## Permissions

- Ask for the least. The manifest grants only `storage`, `sidePanel`,
  `alarms` (the 5-minute self-update check for unpacked installs, and the
  wait of a downloaded update for a run, replay or recording to end),
  `nativeMessaging` (the Windows "Update now" helper), `scripting` (page
  sharing reads the shared tab's text and element list, outlines an element
  and, with "Allow page control" on, clicks and types, and while the person
  records, listens to what they do there; it does nothing without host
  access)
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
  Extension pages ask it through the typed messages in `src/lib/messaging.ts`.
- A message from a page is checked for its sender
  (`sender.id === browser.runtime.id`, and the tab and frame we expect). The
  only one is the page agent's recorded event (`isFromSharedTab` in
  `src/lib/page-recording.ts`); see Recording below.
- Do not use `externally_connectable` or web-accessible resources unless a
  feature needs them, and then scope them to exact origins.

## Page sharing

- Off by default. The side panel's "Share pages" switch (signed in only) turns
  it on; turning it on first asks Chrome for `<all_urls>`. The switch is kept
  in `storage.local` (`pageSharing`), so sharing resumes after a browser or
  worker restart until the user turns it off.
- Each publish names this browser: a random id made once and kept in
  `storage.local` (`browserId`, never synced), and the name the person gives
  it in the side panel (`browserLabel`, default "Chrome on <OS>"). One person
  signed in on several browsers is then several shares, and the server sends
  each command to the one browser it is for. The id is not a credential: the
  sign-in token says whose browser it is.
- Only while the switch is on, every 5 seconds and when tabs or windows
  change, the background sends to the signed-in LuckyPlans server: the open
  tabs of normal windows (title, address, favicon address; the address of
  every tab but the shared one goes without its query and fragment, which
  may hold a token or what was searched for), and for the
  shared tab a JPEG screenshot of its visible part and its text (`document.body.innerText`, at most 200,000
  characters) and a list of its forms, fields, buttons and links (at most
  400; see "Page elements" below). They are sent only when they changed.
  Nothing is captured or sent while the switch is off.
- When the server refuses the sign-in (it ran out, or was withdrawn), nothing
  is sent with it again until the person signs in anew or turns sharing off
  and on; the same sign-in is tried once more every 5 minutes at most. The
  side panel says "sign in again" meanwhile.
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
  sharing stops, including an admin's "pause", and whenever the browser
  starts: it is agreed to for one sitting, while sharing resumes. The server is told whether it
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
    key, CVV, card number, OTP, PIN, a verification, security or one-time
    code, an API key or access token, SSN, IBAN, account number; the list is
    `SECRET_NAME` in `page-agent.ts`, the same as the server's);
  - text that looks like a private key (64 hex characters, a base58 or
    `xprv` key, a key file, a service key such as `sk-…` or `ghp_…`) or a
    recovery phrase (12 to 24 short lowercase words) is not typed anywhere;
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
- Nothing navigates, opens, downloads or uploads by command, with one
  exception: a replay of the person's own recording opens the addresses that
  recording opened (next section but one). A click can follow a link, as a
  person's would.

### Seen while it acts

Whatever acts on the page on request (page control, a replay, a workflow
run) is shown to the person at the browser as it happens, so nothing on
their page moves without them seeing what and why.

- **A frame and a Stop button.** For as long as "Allow page control" is on, the
  shared tab wears a coloured frame, put back within seconds on a page that
  loads anew or removes it; no other tab has one. While something is being
  done the frame pulses and a bar at the bottom offers **Stop**. Stop ends the
  replay or run, drops the action on its way (also in the middle of typing)
  and turns "Allow page control" off. It sits in a closed shadow root and
  takes only a real click; a page that hid it could at most keep the person
  from stopping there, and the side panel's switch does the same. A page's own
  modal dialog covers it: use the side panel then. The frame goes by itself
  20 seconds after the extension stopped renewing it. Admins choose the
  colour, the cursor's pace and whether it has captions in the web app
  (Extension, Rules & skills); that the frame and Stop are there is not a
  setting. Screenshots show the frame, still and without the bar.
- **A drawn cursor.** Before a click, typed text, a selection or a key
  press, a cursor drawn by the extension travels to the element along a
  gentle arc, with a caption next to it: what is about to be done, or the reason
  the server gave. A ring shows where it acted. It is a picture on the page:
  the person's own pointer is never moved or captured, the cursor and its
  parts never take a click (`pointer-events: none`), and it fades after six
  seconds without an action, or stays in place during a run.
- **Always where it acts.** This is how every action, replay step and run
  step is done; nothing turns it on. The page scrolls until the element is
  in sight, inside every panel around it that scrolls by itself (a drawer, a
  list, a dialog) as well as the window, before the cursor goes there.
  Pointing at an element (the outline the workflow analyst or the web app
  asks for) also scrolls there and brings the cursor, without page control,
  since it does nothing to the page.
- **A person's pace.** The page scrolls smoothly to the element, the cursor
  takes about as long as a hand would for the distance, rests, and text is
  typed key by key (`PAGE_PACE` in `page-agent.ts`; a long text in at most
  160 strokes). Times vary a little, as a hand's do. With the limit of 20
  actions a minute, a site is never worked faster than by hand.
- **What the pace is for.** For the person watching, and to be gentle on the
  site. It is not a disguise: the events are still scripted
  (`isTrusted: false`), no `debugger` is used, and nothing is done to look
  like a person to a site that checks. On a site whose terms forbid
  automation, the answer is not to automate it.
- **No guard is loosened.** Every check of page control runs before anything
  is shown (a refusal shows nothing) and again after the cursor arrived,
  since the page may have changed meanwhile; then the action is the same
  one `act` does.
- A tab nobody is looking at is not animated (the cursor is put where it
  goes), and the first action after a page loads comes in from the edge.

### Recording (what the person themselves does)

Sharing shows a page; recording also keeps what its owner does on it, so it
is a separate choice with its own rules.

- **Consent.** Off by default. The person starts it with **Record** in the
  side panel, which appears only while sharing is on, and stops it there. It
  ends whenever sharing ends (the switch, an admin's "pause", signing out) and
  never resumes by itself: its state is in `storage.session` (`pageRecording`),
  gone when the browser closes. The server cannot start a recording.
- **What is kept**, on the signed-in LuckyPlans server, where admins can read
  it: each click (and what a checkbox became), **the text typed into a field**
  (once, when the person leaves the field or presses Enter), the option chosen
  in a select list, Enter, Escape and (in menus and pick lists) arrow keys,
  form submits, each address the shared tab opens, and notes the person
  writes in the side panel. Each comes with a description of the element
  (kind, label, name, its form, the nearest heading, which one it is among
  elements that read the same) and the page's address and title. The server
  keeps the captures sharing already sends alongside them.
- **What is never kept.** What is typed into a password field, a field whose
  `autocomplete` is a card, password or one-time-code token, or one whose
  name, id, label or placeholder reads like a secret: the event says only
  that something was typed there. Text or a note that looks like a private
  key or a recovery phrase. Mouse movement, scrolling, and keys other than
  the ones above. The server applies the same rules again.
- **Whose actions.** Only real input: the recorder ignores events that are
  not trusted (made by the page's scripts) and everything page control does
  on an admin's request.
- **Where from.** `page-agent.ts` listens on the shared tab's top frame only
  while recording. It sends each event to the background with
  `runtime.sendMessage` (a click may unload the page); the background takes
  an event only from this extension, the shared tab and its top frame, and
  answers `false` to any other page, which turns that page's recorder off.
  Other tabs, frames and pages opened in the background are not recorded.
- **No new permission.** It uses `scripting` and the `<all_urls>` access
  sharing already asked for.
- A page that finishes loading slowly is recorded from the moment the tab
  reports its new address or title, not from the first pixel: a click in the
  first instant of a new page can be missed.

### Replay (repeating one of the person's own recordings)

A replay runs a whole recording on the shared tab without a person
confirming each step, so it is narrower than page control in who and what.

- **Whose, and where.** Only a recording the signed-in person made
  themselves, started by them in the web app, run in their own browser. The
  server refuses anyone else (be `docs/browser-replay.md`); an admin cannot
  replay a recording in another person's browser.
- **Consent.** The same "Allow page control" switch as page control, and
  sharing on. A replay is refused while the switch is off, and stops before
  its next step when the switch or sharing goes off, when another tab becomes
  the shared one, when the person presses **Stop replay** in the side panel,
  or when the server says it was stopped in the web app. It is not run while
  the person is recording. One runs at a time. It does not survive a restart
  of the extension and never resumes.
- **What a plan is.** Data from the server, checked here before anything
  runs (`cleanPlan` in `page-replay.ts`): steps of a known kind (open,
  click, type, select, press, manual), each with a description of its
  element (kind, label, name, form, heading, position among elements that
  read the same) and a value. Never a selector, HTML or code. A plan with an
  unknown kind, or one that opens anything but an `http(s)` address, is not
  run at all.
- **Navigation.** A replay is the only thing that sends the shared tab to an
  address by command: the addresses the recording itself opened, in the
  shared tab only. No new tab, no download, no upload.
- **Every guard of page control holds**: nothing is typed into secret
  fields, nothing that looks like a key or a recovery phrase is typed,
  hidden, disabled and covered elements are not acted on, file inputs are not
  touched, the same keys only, the same 20 actions a minute (a replay slows
  down to that; it does not fail on it). Scripted events, no `debugger`.
- **Secrets stay the person's.** A recording never holds what was typed into
  a secret field, so a replay cannot type it: at such a step (and at a file
  to pick) it outlines the field, shows a notice, and waits up to five
  minutes for the person to do it themselves. It goes on when the field is
  filled in and left, or when they press **Continue**. What they typed is not
  read into any answer.
- **A check per step; no guessing.** A step's element must be found by its
  description, and be the only one it could be: when it is not there within
  15 seconds, or several fit and nothing tells them apart, the replay fails
  at that step and nothing after it runs. A checkbox already in the recorded
  state is not clicked again. When the recording went to another address
  after a step, the page must reach an address of the same kind (same site
  and path, numbers and ids aside) or the replay fails.
- **Seen and recorded.** Each action shows the page notice and outline; the
  side panel shows the step being run; the start and the end of a replay are
  listed under "Done on your page". Each step's outcome goes to the server
  (never typed text: only its length), where the web app shows it.
- **No new permission.** `tabs.update` on the shared tab needs none beyond
  what sharing already has.
- Known limits: top frame only, like recording. Sites that insist on real
  (trusted) input ignore scripted events. If the person submits a form
  themselves during a manual step, the steps recorded after it may no longer
  fit the page, and the replay fails there.

### Workflow runs (a replay of what was learned from several recordings)

A workflow of one of the person's own browser agents (be
`docs/browser-agents.md`) reaches the extension as the same kind of plan,
through the same command, and runs under everything above: whose and where,
consent, what a plan is, navigation, every guard of page control. The values
of its parameters are filled in on the server, so the extension sees plain
steps. Two things differ from replaying one recording.

- **Optional steps.** A step the workflow marks optional (it was in some of
  the recordings only) is looked for during 5 seconds and skipped when its
  element is not there. The first step is never optional.
- **Asking the workflow analyst.** Only when the agent's owner set its
  repairs to "confirm" or "auto", and only for a step whose element was not
  found. The extension publishes the page as it is now (the same capture
  sharing sends) and asks the server; the server puts the step and the list
  of the page's elements to a model (the workflow analyst, a role chat on a
  research node), at most three times in a run. What comes back is one of:
  use another element, leave the step out, or stop.
  - The extension takes **only the element's description** from the answer
    (`cleanRepairStep`): the action and the value stay those of the workflow
    step. The analyst cannot make it type something else, open an address,
    or turn a click into typing. No selector, HTML or code is taken.
  - The element is then found and acted on like any recorded one, under every
    guard above, **once**. A failure after the advice fails the run.
  - With "confirm" (the default) the side panel shows what the analyst
    suggests and why, and nothing is done until the person presses
    **Continue**; **Stop replay** refuses it. With "auto" it is done at once,
    and shown in the step's outcome ("With the analyst's help …").
  - No answer within four minutes, or any answer the extension cannot use,
    fails the step as before.
- What this adds to what leaves the browser: nothing new in kind. The page's
  elements (labels, never values) already go to the server while sharing is
  on; during a repair the server shows them to the model.

### Runs of guided workflows (steps the owner taught one at a time)

A guided workflow of one of the person's own browser agents (be
`docs/browser-agents.md`, "Guided workflows") is a graph of steps with
branches and loops, so it cannot arrive as one plan. The server sends an
`agent-run` command naming the run; the extension then asks the server what
to do, does that **one** action on the shared tab, says what came of it,
and asks again (`page-agent-run-runner.ts`). Whose and where, consent, and
every guard of page control are as for a replay. What is particular:

- **What an action is.** One of: open an address, switch to a tab already
  open, click, type, select, press a key, highlight text, read named fields,
  ask the person, rest. A switch names words the tab's address or title holds; only an
  ordinary `http(s)` page that is not LuckyPlans itself can be switched to,
  and it becomes the shared tab (as the web app's tab switch does), so the
  person sees where the agent works. `cleanAction` checks
  each one before anything is done: only these kinds, only `http(s)`
  addresses, an element only as a description (kind, label, position among
  its likes), every text cut to size. No selector, HTML or code is taken,
  and an action of a kind this version does not know ends the run.
  An `open` of a taught step has arrived when the tab is on the site the
  address names (with or without "www.", never from https down to http),
  wherever the site sent it on to; a step learned from a recording is held
  to the address its recording reached.
- **Highlighting text.** A `highlight` step names text the page shows (or
  "first words … last words") and, optionally, an element to start looking
  from. The page agent finds it in the rendered text (hidden elements,
  scripts and the extension's own notices left out; spaces, quote styles and
  then letter case ignored) and makes it the page's own selection, as if the
  person had dragged over it, painted with the CSS Custom Highlight API so it
  shows while the side panel has focus. The paint goes when the selection
  changes. Nothing is copied, typed or clicked, and nothing leaves the page
  but the number of characters selected and their first words. Like every
  run step it needs page control on.
- **"The first one" is a place, not a selector.** A step may name an item of
  a list by its number, with the heading above the list. The page agent finds
  the list itself (repeated siblings), and in the item the control with the
  label given or, without one, the item's title link. When two lists or two
  controls could be meant it does nothing and says so. Without a label it
  never takes a button that reads like submit, pay, delete and the like: such
  a button must be named by its words, and then the person is asked.
- **The person decides what commits them.** A step whose control reads like
  submit, send, apply, pay, buy, delete, publish and the like, or that the
  owner marked, waits in the side panel: it says what is about to be done
  (never the text to be typed) and nothing happens until **Continue**. **Not
  this one** or five minutes without an answer count as "no", and the step
  is reported as not done. The extension decides this by the control's own
  label as well as by what the server says, so a server that forgot to mark
  a step cannot make it go through unasked. Three more things wait the same
  way. Enter pressed in a field (it sends the form, or the message in a chat
  box), unless the field only searches. A control that, as the page has it
  when the step is about to be done, reads like one of those words or is the
  button that sends its form (not a search form): a step that said "Next" and
  finds "Place order", or a button found by its name. And an `open`, a
  switch of tabs or a `read` the owner marked.
- **Reading.** For a `read` step the page agent returns the text of the
  elements the step describes (`read` in `page-agent.ts`), with the cursor
  visiting each so the person sees what is taken. A field that takes a
  secret is never read, and a value that looks like a key is left out. For
  fields with no known place, the extension publishes the page as sharing
  does and the server reads them from that capture (a model on a research
  node does the reading). Nothing new in kind leaves the browser: page text
  and element labels already go to the server while sharing is on. What is
  new is that a few field values the owner named are kept on the server as
  the agent's records.
- **Decisions are made on the server**, by a rule or by a model choosing
  among options the owner wrote. The extension never receives a decision to
  carry out, only the next action; a model cannot hand it anything but one
  of the action kinds above.
- **Pace.** Every action is shown and paced as in "Seen while it acts", with
  a pause between two actions that the server sends with each action (3 to
  10 seconds unless an admin set another, at most 10 minutes; about a second
  from a server that sends none), inside the limit of 20 actions a minute.
  The extension checks again whether it was stopped after the pause. A `rest` is kept by the server; the extension only asks
  again every 20 seconds.
- **Stopping.** **Stop agent** in the side panel, turning off "Allow page
  control" or sharing, another tab becoming the shared one, or the server
  not answering five times in a row: the extension stops before its next
  action and tells the server. A run does not survive a restart of the
  extension and never resumes by itself. An update of the extension waits
  for a run, a replay or a recording to end before it reloads.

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
