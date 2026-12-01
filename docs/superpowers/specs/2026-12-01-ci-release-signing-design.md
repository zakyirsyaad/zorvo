# CI Release Signing via GitHub Environment (`release`)

## Intent & Why

Signing Zorvo releases on the maintainer's Mac requires downloading the ~88 MB universal macOS `release-build` artifact from GitHub Actions and re-uploading ~160 MB of release assets. On slow or throttled ISP routes to GitHub's artifact CDN, this takes 20+ minutes and frequently resets. Because `zakyirsyaad/zorvo` is a public repository, GitHub Environments with Required Reviewers and tag-only deployment policies (`v*`) are available for free. Moving signing and publishing into an isolated GitHub Actions job behind that approval gate eliminates local bandwidth bottlenecks while keeping build dependencies isolated from the updater private key.

## Goals, Non-Goals & Anti-Goals

- **Goals:**
  - Keep the `macos` build job completely isolated from the updater private key and release write permissions (`contents: read`, `APPLE_*` secrets only, one-off key).
  - Add an isolated `sign` job (`needs: macos`, `environment: release`, `permissions: contents: write`) that runs after maintainer approval, verifies the downloaded `release-build` artifact with the same checks as local signing (`checkArtifact`, `checkCodeSignature`, `checkDownloadPolicy`, `checkManifest`), signs using the pinned `scripts/updater-signer` CLI (`npm ci --ignore-scripts`), uploads all 6 assets atomically to a draft release, and publishes it (`latest` for stable tags, `prerelease` for tags with `-`).
  - Keep Discord `#activity` notifications working for CI-published stable releases (since `GITHUB_TOKEN`-published releases do not trigger `discord-release.yml`) via an isolated `notify` job (`permissions: {}`, no checkout) while leaving `discord-release.yml` intact for manual publishes.
  - Preserve `scripts/sign-release.mjs` as a working local fallback.
- **Non-Goals:**
  - Adding `workflow_dispatch` triggers (tag push `v*` remains the only trigger so the `v*` deployment policy holds cleanly).
  - Changing the updater public key, download policy, or DMG notarization flow.
- **Anti-Goals:**
  - Never expose `TAURI_SIGNING_PRIVATE_KEY` or `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to the `macos` build job or any `pnpm install` / Cargo build step.
  - Never publish a half-uploaded release or an unverified `latest.json`.
  - Never read or print `~/.tauri/zorvo-updater.key` from an AI session; the maintainer uploads the 2 secrets directly.

## Constraints

- Every GitHub Action in `.github/workflows/release.yml` stays pinned to a 40-character commit SHA.
- `scripts/release-workflow.test.mjs` must enforce the job boundary: `macos` has no `environment`, no write permission, no `GITHUB_TOKEN`, and only `APPLE_*` secrets; `sign` requires `needs: macos`, `environment: release`, `contents: write`, no `pnpm install`/`cargo`, and only named secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `GITHUB_TOKEN`).
- `scripts/discord-release-workflow.test.mjs` stays green without modifying `.github/workflows/discord-release.yml`.

## Approaches Considered

1. **Environment `release` + Required Reviewer → auto publish (Selected):** Push tag `vX.Y.Z` → `macos` builds (~15 min) → GitHub pauses at `release` environment for maintainer approval → `sign` verifies, signs, uploads 6 assets to a draft, and publishes `latest` (~30 s) → `notify` posts stable releases to Discord. Best balance of security (human gate before the key is accessed, build job never touches the key) and zero local upload/download.
2. **No reviewer → auto draft:** Convenient, but any tag push immediately accesses the signing key without human review.
3. **No reviewer → full auto `latest`:** Zero clicks, but no approval gate before key access or public release.

## Design Summary

- **`.github/workflows/release.yml`:**
  - `macos`: unchanged build job (`contents: read`, `APPLE_*` secrets, one-off key, uploads `release-build` artifact).
  - `sign`: `needs: macos`, `environment: release`, `runs-on: macos-latest`, `permissions: { contents: write }`, `timeout-minutes: 15`. Checks out the tag (`persist-credentials: false`), sets up Node from `.nvmrc`, downloads `release-build` via pinned `actions/download-artifact` into `$RUNNER_TEMP/release-build`, and runs `node scripts/sign-release-ci.mjs "$TAG" "$RUNNER_TEMP/release-build"` with `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and `GH_TOKEN: ${{ github.token }}`. Outputs `release_url` and `release_notes` for `notify`.
  - `notify`: `needs: sign`, `if: ${{ !contains(github.ref_name, '-') }}`, `runs-on: ubuntu-latest`, `permissions: {}`, `timeout-minutes: 5`. No checkout, no actions; single shell step posting to `secrets.DISCORD_RELEASES_WEBHOOK` (skipped gracefully if unset), matching `discord-release.yml`'s embed format and truncation rules.
- **`scripts/sign-release-ci.mjs` (+ unit tests `scripts/sign-release-ci.test.mjs`):**
  - Reuses `release-checks.mjs`, `release-github.mjs`, `signer-cli.mjs`, `updater-manifest.mjs`, `check-updater-signing.mjs`, and `public-docs.mjs`.
  - Validates tag format, `tauri.conf.json` version, `CHANGELOG.md` notes, `checkArtifact` (DMG + `.app.tar.gz` with pubkey inside), and `checkCodeSignature` (`codesign --verify --deep --strict`).
  - Writes `TAURI_SIGNING_PRIVATE_KEY` from env to a `0600` file inside a temp dir (always deleted in `finally`), signs via the pinned `scripts/updater-signer` CLI (`npm ci --ignore-scripts`, isolated env), verifies `latest.json` before any GitHub write, uploads all 6 assets to a draft release, verifies the final `latest.json` with the real asset URL, uploads `latest.json`, and runs `gh release edit <tag> --draft=false` (`--latest` for stable, `--prerelease --latest=false` for prereleases).
- **Tests & Docs:**
  - Update `scripts/release-workflow.test.mjs` to lock down all 3 jobs (`macos`, `sign`, `notify`).
  - Add unit tests in `scripts/sign-release-ci.test.mjs`.
  - Update `docs/development.md` and `CLAUDE.md` to document the new default CI signing flow and local fallback.
- **One-time GitHub setup:**
  - Create GitHub Environment `release` with Required Reviewer `zakyirsyaad` and custom tag policy `v*`.
  - Maintainer sets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in Environment `release` directly via their own terminal (`gh secret set --env release ...`) or GitHub UI.
