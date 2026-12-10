# Releasing and auto-update

The extension is not in the Chrome Web Store. It is installed on our own
machines by Chrome policy and updates itself from an update site we host on
GitHub Pages:

```
https://takeshi-su57.github.io/chrome-extension/updates.xml   <- Chrome polls this
https://takeshi-su57.github.io/chrome-extension/luckyplans-<version>.crx
```

Extension ID: `lfmjgdoppdeaehdcgoimjnepdgdkoalp`. It comes from the signing
key, so it never changes as long as the same key signs every release.

## Release a new version

Nothing to do: **every merge to main releases a new version.**
`.github/workflows/release.yml`:

1. picks the version bump from the commit messages since the last release
   (conventional commits): `feat:` → minor, `type!:` or `BREAKING CHANGE` →
   major, anything else (`fix:`, `chore:`, ...) → patch,
2. runs typecheck, lint, format, unit tests, the production build and the
   Chrome smoke test with the new version,
3. signs `luckyplans-<version>.crx` with the `CRX_PRIVATE_KEY` secret and
   checks the key still gives the expected extension ID,
4. only then commits `chore(release): vX.Y.Z` to main (as github-actions[bot]),
   tags it, creates a GitHub Release with the `.crx` and the zip,
5. publishes the update site (`updates.xml`, the `.crx`) to GitHub Pages.

A failed run changes nothing (no commit, no tag, no release), so fix the cause
and re-run it, or just merge the fix. Changes that only touch docs (`*.md`,
`docs/`) do not release. To release by hand, or force a bump size: Actions →
**Release** → **Run workflow**, or `gh workflow run release.yml -f bump=minor`.

Installed copies pick the new version up at their next update check (Chrome
checks every few hours and at start-up). Once downloaded, the extension
restarts itself to apply it (`runtime.onUpdateAvailable` in `background.ts`),
which closes an open side panel.

To check at once on one machine: `chrome://extensions` → Developer mode →
**Update**.

## Set up a machine (once)

Chrome only accepts an extension from outside the Web Store when a policy
says so. The policy also installs it, keeps it installed and lets it update.

### Linux (Google Chrome)

```bash
sudo mkdir -p /etc/opt/chrome/policies/managed
sudo tee /etc/opt/chrome/policies/managed/luckyplans.json >/dev/null <<'JSON'
{
  "ExtensionInstallForcelist": [
    "lfmjgdoppdeaehdcgoimjnepdgdkoalp;https://takeshi-su57.github.io/chrome-extension/updates.xml"
  ]
}
JSON
```

Restart Chrome. The extension appears within a minute; `chrome://policy`
shows the policy and `chrome://extensions` shows the extension as "Installed
by your administrator". For Chromium the folder is
`/etc/chromium/policies/managed/`.

### Windows and macOS

Chrome on Windows and macOS ignores this policy for extensions outside the
Web Store unless the browser is managed: a Windows machine joined to an
Active Directory domain, a Mac enrolled in MDM, or a browser enrolled in
**Chrome Enterprise Core** (free; needs a Google admin account). With Chrome
Enterprise Core, add the extension in the Admin console under Chrome browser →
Apps & extensions → "Add Chrome app or extension by ID" → "From a custom URL",
with the ID and update URL above, and set it to Force install. This route is
not yet tested on our machines.

### Debugging a policy-installed copy

Chrome disables DevTools on policy-installed extensions by default. To inspect
it, add `"DeveloperToolsAvailability": 1` to the policy. For development, use
`npm run dev` or load `.output/chrome-mv3` unpacked instead: an unpacked copy
gets a different ID, so it runs next to the installed one.

## The signing key

- The private key signs every release. **If it is lost, installed copies can
  never be updated again** (a new key means a new extension ID, so every
  machine must be set up again). If it leaks, anyone could sign an update our
  machines would accept.
- It lives in the repository secret `CRX_PRIVATE_KEY` and in one offline
  backup (a password manager). Never commit it.
- Set the secret again: `gh secret set CRX_PRIVATE_KEY < chrome-extension.pem`

## Test the update path locally

```bash
npm run build
CRX_PRIVATE_KEY_PATH=~/.config/luckyplans/chrome-extension.pem \
RELEASE_BASE_URL=https://takeshi-su57.github.io/chrome-extension/ npm run pack
ls .output/release     # updates.xml, luckyplans-<version>.crx, index.html
```

`RELEASE_BASE_URL` must match the manifest's `update_url`. To point a test
build at a local server, set the same `RELEASE_BASE_URL` for `npm run build`.
