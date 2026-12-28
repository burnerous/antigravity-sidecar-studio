# Sidecar Studio (`antigravity-sidecar-studio`) — Maintainer Guide

- **Reuse First**: Before adding helpers or rules, search `sidecars/studio/lib/` and `sidecars/studio/public/shared.js`.
- **Rule Boundary**: Keep maintainer rules in this root `AGENTS.md` (excluded from release zips); keep end-user runtime rules only in `rules/AGENTS.md` (globally injected).
- **Verification**: Run `npm --prefix sidecars/studio test` (self-tests + repo guards) and `npm --prefix sidecars/studio run test:prop`.
- **Release**: Run `node scripts/release.mjs <x.y.z> --dry-run --notes-file <path>`, then without `--dry-run`. Use local Git identity `Lu0H1N <128958606+burnerous@users.noreply.github.com>` and set `HTTP_PROXY` / `HTTPS_PROXY` to `http://127.0.0.1:7897` when pushing or invoking `gh`.
- **Pre-commit Size Guard**: `.git/hooks/pre-commit` runs `scripts/check-file-size.mjs` (20 KB cap; legacy files >20 KB allow <=4 KB growth per commit). Plan module splits early when growing large files (`app.js`, `server.mjs`, `text-viewer.js`, `markdown-local-images.js`, large test files); never bypass hooks without explicit user action.
- **JSDOM Harness**: Never overwrite JSDOM's `window.AbortController` with Node's `AbortController` in `withStudioHarness` `beforeApp(window)` (cross-realm `AbortSignal` breaks `addEventListener(..., { signal })` in `compact-chrome.js`).
