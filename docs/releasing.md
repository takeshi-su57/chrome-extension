# Releasing and auto-update

The extension is not in the Chrome Web Store. Every merge to main publishes a
new version to our update site on GitHub Pages, and installed copies update
themselves from it:

```
https://takeshi-su57.github.io/chrome-extension/
  latest.json, luckyplans-<version>.zip,
  install.ps1, update.ps1, native-host.ps1                         <- Windows (unpacked) installs
  updates.xml, luckyplans-<version>.crx                            <- Linux (policy) installs
```

## Windows: first install (once per PC)

No admin rights needed. About two minutes.

1. **Open PowerShell**: press <kbd>Win</kbd>, type `PowerShell`, press Enter
   (a normal window, not "Run as administrator").
2. **Paste this line and press Enter:**

   ```powershell
   & ([scriptblock]::Create((Invoke-RestMethod https://takeshi-su57.github.io/chrome-extension/install.ps1)))
   ```

   It downloads the latest release to
   `%LOCALAPPDATA%\LuckyPlans\chrome-extension`, adds a scheduled task named
   **LuckyPlans extension update** (checks every hour and at sign-in),
   registers the helper behind the extension's **Update now** button (a
   Chrome native messaging host, for your Windows user only), and copies the
   folder path to your clipboard.

3. **Load it in Chrome:**
   1. Open `chrome://extensions`.
   2. Turn on **Developer mode** (switch at the top right). Leave it on:
      without it Chrome turns the extension off at its first update.
   3. Click **Load unpacked**, paste the path from the clipboard into the
      folder box (or browse to `C:\Users\<you>\AppData\Local\LuckyPlans\chrome-extension`),
      and click **Select Folder**.
4. **Pin and open it:** click the puzzle icon in the toolbar → pin
   **LuckyPlans** → click the LuckyPlans icon. The side panel opens.
5. **Sign in** with your LuckyPlans email and password. Use **Start live
   status** to check the connection.

## Windows: updates

Nothing to do. After a merge to main:

| When              | What happens                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| ~5 min            | The release workflow publishes the new version (Actions → Release).                                       |
| within 1 hour     | The scheduled task downloads it into the folder (also at sign-in).                                        |
| within 5 more min | The extension sees the new version on disk and restarts itself. An open side panel closes; open it again. |

**Check and update from the extension:** the side panel's **Version** card
shows the installed and the latest version ("Up to date" or "Update
available"). **Check for updates** asks the update site again; **Update now**
downloads the latest release at once (through the helper) and restarts the
extension on it.

Without the extension: in PowerShell run
`Start-ScheduledTask 'LuckyPlans extension update'`, then wait up to 5 minutes.
History of updates: `%LOCALAPPDATA%\LuckyPlans\update.log`.

### Windows: troubleshooting

- **"The Windows updater is not set up on this PC"** after Update now: run
  the install line again (installs from before v0.3 have no helper).
- **Installed before the Update now button existed (v0.2.x)?** Run the
  install line again, then in `chrome://extensions` remove LuckyPlans and
  **Load unpacked** the same folder once more: the extension now has a fixed
  ID, so Chrome sees it as a new extension. Sign in again afterwards.

- **"Update failed" in update.log**: no internet, or the site is mid-publish;
  the next hourly run retries. A download whose checksum does not match is
  rejected and the installed copy is left alone.
- **The extension shows as turned off** after an update: Developer mode was
  switched off. Turn it on and switch the extension back on.
- **Chrome warns about developer mode extensions** at start-up: expected for
  this kind of install; close the warning.
- **Repair** the setup: run the install line again. **Uninstall**: remove the
  extension in `chrome://extensions`, then in PowerShell:

  ```powershell
  Unregister-ScheduledTask 'LuckyPlans extension update' -Confirm:$false
  Remove-Item -Recurse 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\xyz.luckyplans.updater'
  Remove-Item -Recurse "$env:LOCALAPPDATA\LuckyPlans"
  ```

### Why this route on Windows

Chrome on Windows only accepts a policy-installed extension from outside the
Web Store on a PC joined to an Active Directory domain (maybe also with
Chrome Enterprise Core cloud management; not confirmed, not tested). An
unpacked folder plus a scheduled task works on any PC without an admin
account. The trade-off: Developer mode must stay on, and an update arrives
within about an hour instead of being pushed by Chrome.

## Linux: install by policy (once per machine)

Chrome on Linux accepts our signed `.crx` when a policy allows it, and then
updates it itself (every few hours and at start-up):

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

Restart Chrome. The extension appears within a minute, "Installed by your
administrator". The side panel's **Update now** asks Chrome to check the
update site at once. For Chromium the folder is `/etc/chromium/policies/managed/`.
Chrome disables DevTools on policy-installed extensions; add
`"DeveloperToolsAvailability": 1` to the policy to inspect it.

Extension ID: `lfmjgdoppdeaehdcgoimjnepdgdkoalp`, for every install. It comes
from the signing key; the manifest's `key` (the public half) gives unpacked
installs the same ID, which the Windows helper's `allowed_origins` needs.

## How a release is made

Nothing to do: **every merge to main releases a new version.**
`.github/workflows/release.yml`:

1. picks the version bump from the commit messages since the last release
   (conventional commits): `feat:` → minor, `type!:` or `BREAKING CHANGE` →
   major, anything else (`fix:`, `chore:`, ...) → patch,
2. runs typecheck, lint, format, unit tests, the production build and the
   Chrome smoke test with the new version,
3. signs `luckyplans-<version>.crx` with the `CRX_PRIVATE_KEY` secret (checking
   the key still gives the expected extension ID) and builds the update site:
   `updates.xml`, the `.crx`, the zip, `latest.json` (version + SHA-256) and the
   Windows scripts,
4. only then commits `chore(release): vX.Y.Z` to main (as github-actions[bot]),
   tags it and creates a GitHub Release with the `.crx` and the zip,
5. publishes the update site to GitHub Pages.

A failed run changes nothing (no commit, no tag, no release), so fix the cause
and re-run it, or just merge the fix. Every merge starts a run, but one where
nothing besides docs (`*.md`, `docs/`) changed since the last release skips
without releasing. Runs go one at a time: if main moves while a run builds
(another merge), that run stops and the next run releases everything. To
release by hand, or force a bump size: Actions →
**Release** → **Run workflow**, or `gh workflow run release.yml -f bump=minor`.

## The signing key

- The private key signs every `.crx`. **If it is lost, policy installs can
  never be updated again** (a new key means a new extension ID). If it leaks,
  anyone could sign an update those machines would accept.
- It lives in the repository secret `CRX_PRIVATE_KEY` and in one offline
  backup (a password manager). Never commit it.
- Set the secret again: `gh secret set CRX_PRIVATE_KEY < chrome-extension.pem`
- Unpacked (Windows) installs trust the update site itself: HTTPS from GitHub
  Pages, with the zip checked against the SHA-256 in `latest.json`. Whoever
  can push to this repository's main can ship an update.

## Test the update path locally

```bash
npm run zip
CRX_PRIVATE_KEY_PATH=~/.config/luckyplans/chrome-extension.pem \
RELEASE_BASE_URL=https://takeshi-su57.github.io/chrome-extension/ npm run pack
ls .output/release   # updates.xml, .crx, .zip, latest.json, install.ps1, update.ps1, index.html
```

`RELEASE_BASE_URL` must match the manifest's `update_url`. `update.ps1` takes
`-BaseUrl` and `-Root` to point it at a local copy of the site.
