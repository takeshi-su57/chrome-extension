# Agent notes

- WXT + React + TypeScript, Manifest V3, Chrome only for now. Read README.md and SECURITY.md first.
- WXT auto-imports are off (`imports: false`). Import explicitly: `browser` from `wxt/browser`,
  `storage` from `wxt/utils/storage`, `defineBackground` from `wxt/utils/define-background`, etc.
- The manifest comes from `wxt.config.ts`; never hand-write `manifest.json`.
- New cross-context calls: add to `src/lib/messaging.ts`, handle in `background.ts`.
- New permissions need a reason in the PR description. Prefer optional/runtime permissions and `activeTab`.
- TypeScript is pinned to 6.0.x because typescript-eslint does not support 7 yet.
- Run `npm run check` and `npm run build` before opening a PR.
