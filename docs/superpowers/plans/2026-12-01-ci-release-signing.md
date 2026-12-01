# CI Release Signing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Zorvo release signing and publishing into an isolated GitHub Actions job behind the `release` Environment (Required Reviewer + `v*` tag policy), with automatic publish and Discord announcement, while preserving `scripts/sign-release.mjs` as a local fallback.

**Architecture:** `.github/workflows/release.yml` runs three isolated jobs: `macos` (unchanged build with `contents: read`, `APPLE_*` secrets only, one-off key, uploads `release-build`), `sign` (`needs: macos`, `environment: release`, `permissions: contents: write`, runs `node scripts/sign-release-ci.mjs` using the pinned `scripts/updater-signer` CLI without `pnpm install`, verifies artifact + `codesign` + `latest.json`, uploads 6 assets to a draft, then publishes), and `notify` (`needs: sign`, stable tags only, `permissions: {}`, no checkout, posts to `DISCORD_RELEASES_WEBHOOK`).

**Tech Stack:** Node.js 26 ESM (`scripts/*.mjs`), Vitest, GitHub Actions YAML, `gh` CLI, pinned `@tauri-apps/cli` in `scripts/updater-signer`.

**Spec:** `docs/superpowers/specs/2026-12-01-ci-release-signing-design.md`

## Global Constraints

- Every GitHub Action in `.github/workflows/release.yml` must be pinned to a full 40-character commit SHA (`actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333` for `v8.0.2`).
- The `macos` job must have `contents: read`, no `environment`, no `needs`, no `GITHUB_TOKEN`/`GH_TOKEN`, and only `APPLE_*` secrets.
- The `sign` job must require `needs: macos`, `environment: release`, `permissions: contents: write`, never run `pnpm install` or `cargo`, and read only named secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, plus `github.token`).
- The `notify` job must require `needs: sign`, guard against prereleases (`!contains(github.ref_name, '-')`), have `permissions: {}`, use no actions/checkout, read only `secrets.DISCORD_RELEASES_WEBHOOK`, and exit 0 when the webhook secret is unset.
- `.github/workflows/discord-release.yml` must remain untouched so `scripts/discord-release-workflow.test.mjs` stays green.
- Never read or print `~/.tauri/zorvo-updater.key`; the maintainer uploads `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to Environment `release` directly.

## Review Focus

- Missing or blank `TAURI_SIGNING_PRIVATE_KEY` must fail immediately before any artifact check or GitHub write, and the temporary `0600` key file must always be removed in `finally` even when signing or verification fails.
- Re-running on an already-published tag must fail before mutating the release and still delete the temporary key file.
- Pre-release tags (e.g. `v0.25.0-rc.1`) must publish with `--draft=false --prerelease --latest=false` (never stealing `latest`) and skip the `notify` job.
- A bad signing key or mismatched manifest must fail during pre-upload `makeLatestJson` verification before `ensureDraft` creates or edits anything on GitHub.
- When `DISCORD_RELEASES_WEBHOOK` is empty (e.g. a fork), `notify` exits 0 without failing the release run.

---

### Task 1: Add `publishRelease` and `scripts/sign-release-ci.mjs` with TDD

**Files:**
- Modify: `scripts/release-github.mjs` (export `publishRelease`)
- Modify: `scripts/sign-release.mjs` (export `stage` and `makeLatestJson` for reuse)
- Create: `scripts/sign-release-ci.mjs`
- Create: `scripts/sign-release-ci.test.mjs`

**Interfaces:**
- Consumes: `assetNames`, `checkArtifact`, `checkCodeSignature`, `checkDownloadPolicy`, `fail`, `readConfig`, `ReleaseError` from `./release-checks.mjs`; `SOURCE_REPO`, `assetUrl`, `ensureDraft`, `runGh`, `uploadAssets`, `uploadFile` from `./release-github.mjs`; `ensureSignerCli`, `scrubSecrets`, `withoutProjectDirs` from `./signer-cli.mjs`; `releaseNotes` from `./public-docs.mjs`; `signWithTauri`, `stage`, `makeLatestJson` from `./sign-release.mjs`.
- Produces:
  - `publishRelease(gh, { repo, tag, prerelease }): string` in `scripts/release-github.mjs` — publishes draft `tag` (`--draft=false --latest` for stable; `--draft=false --prerelease --latest=false` for prerelease) and returns the release's `url`.
  - `signReleaseCi({ tag, buildDir, privateKey, password, root, outputFile, deps }): Promise<{ url: string, notes: string }>` and `main(argv, env)` in `scripts/sign-release-ci.mjs`.

- [ ] **Step 1: Write failing unit tests in `scripts/sign-release-ci.test.mjs`**

Tests to include (reusing the Ed25519 minisign helpers from `scripts/sign-release.test.mjs`):
1. `signs, verifies, uploads 6 assets to draft, publishes stable release as latest, writes GITHUB_OUTPUT, and removes the temp key file` — verifies `gh` calls (`release view`, `release create --draft`, `release upload`, `release edit --draft=false --latest`), asserts `latest.json` matches real asset API URL, asserts `GITHUB_OUTPUT` contains `release_url` and `release_notes`, asserts temp `updater.key` file passed to `sign` had mode `0o600` and no longer exists after return.
2. `publishes a prerelease with --prerelease --latest=false` — tag `v0.6.1-rc.1` passes `--prerelease` and `--latest=false` to `gh release edit`.
3. `rejects missing or blank TAURI_SIGNING_PRIVATE_KEY before touching GitHub` — fails with `ReleaseError` and 0 `gh` calls.
4. `refuses an already-published release and still deletes the temporary key file` — `gh release view` returns `"false"` (`isDraft: false`), fails with `ReleaseError`, temp key file is deleted.
5. `fails before creating a draft when signing produces a wrong-key signature and still deletes the temporary key file` — fake signer signs with a different Ed25519 key, fails before `release create`, 0 `gh` write calls, temp key file is deleted.

- [ ] **Step 2: Run tests to verify RED**

Run: `pnpm vitest run scripts/sign-release-ci.test.mjs`
Expected: FAIL (cannot resolve `./sign-release-ci.mjs` or `publishRelease`).

- [ ] **Step 3: Export `publishRelease` in `scripts/release-github.mjs` and export `stage`/`makeLatestJson` in `scripts/sign-release.mjs`**

In `scripts/release-github.mjs`:
- Add `export function publishRelease(gh, { repo, tag, prerelease })`: runs `gh release edit <tag> --repo <repo> --draft=false` plus `...(prerelease ? ["--prerelease", "--latest=false"] : ["--latest"])`, then queries `gh release view <tag> --repo <repo> --json url --jq .url` and returns the trimmed URL.

In `scripts/sign-release.mjs`:
- Add `export` to `stage` and `makeLatestJson` (zero behavior change to existing local flow).

- [ ] **Step 4: Implement `scripts/sign-release-ci.mjs`**

Implement `signReleaseCi` and `main(argv, env)`:
- Validate `tag` against `^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$`, require non-empty `privateKey` and existing `buildDir`.
- Read `tauri.conf.json` and `CHANGELOG.md`, verify `config.version === version` and non-empty `releaseNotes`.
- Verify `checkArtifact` and `checkCodeSignature` on `buildDir`.
- Inside `work = mkdtempSync(...)` with `try ... finally { rmSync(work, { recursive: true, force: true }); }`:
  - Write `privateKey` to `join(work, "updater.key")` with `{ mode: 0o600 }`.
  - Stage assets into `join(work, "upload")`, sign `packagePath` via `deps.sign`, pre-check `makeLatestJson` with placeholder URL before any GitHub write.
  - Call `ensureDraft`, `uploadAssets`, `assetUrl`, `makeLatestJson` (with real asset URL), `uploadFile`, and `publishRelease`.
  - If `outputFile` is set, append `release_url` and `release_notes` using random `EOF_<hex>` heredoc delimiters.
- In `main(argv, env)`: extract `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, immediately call `scrubSecrets(process.env)` and sanitize `process.env.PATH = withoutProjectDirs(process.env.PATH, ROOT)`, run `signReleaseCi` with `ensureSignerCli` + `signWithTauri`.

- [ ] **Step 5: Run script tests to verify GREEN**

Run: `pnpm vitest run scripts/sign-release-ci.test.mjs scripts/sign-release.test.mjs scripts/release-github.test.mjs`
Expected: All tests PASS.

- [ ] **Step 6: Commit Task 1**

```bash
git add scripts/release-github.mjs scripts/sign-release.mjs scripts/sign-release-ci.mjs scripts/sign-release-ci.test.mjs
git commit -m "feat: add CI release signing and auto-publish script"
```

---

### Task 2: Add `sign` and `notify` jobs to `.github/workflows/release.yml` and lock security boundaries in `scripts/release-workflow.test.mjs`

**Files:**
- Modify: `scripts/release-workflow.test.mjs`
- Modify: `.github/workflows/release.yml`

**Interfaces:**
- Consumes: `scripts/sign-release-ci.mjs` (`node scripts/sign-release-ci.mjs "$TAG" "$RUNNER_TEMP/release-build"`), `BUILD_ARTIFACT` (`release-build`).
- Produces: 3-job `.github/workflows/release.yml` (`macos`, `sign`, `notify`) with security boundary tests in `scripts/release-workflow.test.mjs`.

- [ ] **Step 1: Update `scripts/release-workflow.test.mjs` with the new security assertions (RED)**

Update tests to assert:
1. Workflow has exactly 3 jobs: `["macos", "sign", "notify"]`, top-level `permissions: contents: read`, triggered only on `push: tags: ["v*"]`.
2. `macos` job: NO `needs`, NO `environment`, NO `permissions`, NO `GITHUB_TOKEN`/`GH_TOKEN`/`github.token`, NO `TAURI_SIGNING_PRIVATE_KEY` secret, ONLY `APPLE_*` secrets, still makes and uses `one-off.key` without uploading it.
3. `sign` job: `needs: macos`, `environment: release`, `permissions: contents: write`, uses pinned `actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333`, never runs `pnpm` or `cargo`, reads only `secrets.TAURI_SIGNING_PRIVATE_KEY` and `secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (no `secrets[`/`toJSON(secrets)`/`secrets: inherit`), invokes `node scripts/sign-release-ci.mjs`.
4. `notify` job: `needs: sign`, `if: ${{ !contains(github.ref_name, '-') }}`, `permissions: {}`, uses NO `uses:` actions / checkout / `pnpm` / `npm` / `node`, reads ONLY `secrets.DISCORD_RELEASES_WEBHOOK`, exits cleanly if `WEBHOOK` is empty, and places all `${{ ... }}` expressions only in `env:` or the job `if:`.
5. Every `uses:` across the whole workflow is pinned to a 40-char commit SHA.

- [ ] **Step 2: Run workflow tests to verify RED**

Run: `pnpm vitest run scripts/release-workflow.test.mjs`
Expected: FAIL against the old single-job `release.yml`.

- [ ] **Step 3: Update `.github/workflows/release.yml`**

Keep `macos` job intact (only update top comment to explain the 3-job flow). Add:
- `sign` job (`needs: macos`, `environment: release`, `runs-on: macos-latest`, `timeout-minutes: 15`, `permissions: { contents: write }`, outputs `release_url` and `release_notes`):
  - `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1` (`persist-credentials: false`)
  - `actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1` (`node-version-file: .nvmrc`)
  - `actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333` (`name: release-build`, `path: ${{ runner.temp }}/release-build`)
  - `Sign, verify, and publish release` (`id: sign`) running `node scripts/sign-release-ci.mjs "$TAG" "$RUNNER_TEMP/release-build"` with env `TAG: ${{ github.ref_name }}`, `GH_TOKEN: ${{ github.token }}`, `TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}`.
- `notify` job (`needs: sign`, `if: ${{ !contains(github.ref_name, '-') }}`, `runs-on: ubuntu-latest`, `timeout-minutes: 5`, `permissions: {}`):
  - Single shell step `Post to Discord` with env `WEBHOOK: ${{ secrets.DISCORD_RELEASES_WEBHOOK }}`, `TAG: ${{ github.ref_name }}`, `URL: ${{ needs.sign.outputs.release_url }}`, `BODY: ${{ needs.sign.outputs.release_notes }}`. If `[ -z "$WEBHOOK" ]`, exit 0; else format and `curl` identically to `discord-release.yml`.

- [ ] **Step 4: Run workflow and lint checks to verify GREEN**

Run: `pnpm vitest run scripts/release-workflow.test.mjs scripts/discord-release-workflow.test.mjs && pnpm lint`
Expected: All tests PASS, 0 lint errors/warnings.

- [ ] **Step 5: Commit Task 2**

```bash
git add .github/workflows/release.yml scripts/release-workflow.test.mjs
git commit -m "ci: sign and auto-publish releases in approved release environment"
```

---

### Task 3: Update Documentation (`docs/development.md`, `CLAUDE.md`) and Design Spec

**Files:**
- Modify: `docs/development.md` (Releasing section)
- Modify: `CLAUDE.md` (App updates release description)
- Commit: `docs/superpowers/specs/2026-12-01-ci-release-signing-design.md` and `docs/superpowers/plans/2026-12-01-ci-release-signing.md`

**Interfaces:**
- Consumes: Final `.github/workflows/release.yml` and `scripts/sign-release-ci.mjs`.
- Produces: Up-to-date maintainer release instructions and architecture reference.

- [ ] **Step 1: Update `docs/development.md` and `CLAUDE.md`**

Document:
- Default CI signing flow: push tag `vX.Y.Z` → `macos` builds → approve `release` environment deployment in GitHub → `sign` verifies, signs with pinned `scripts/updater-signer`, uploads 6 assets to a draft, and publishes `latest` (or prerelease) → `notify` posts stable releases to Discord.
- One-time GitHub Environment `release` setup (`Required reviewers`, `v*` tag deployment policy, environment secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`).
- Local fallback (`node scripts/sign-release.mjs vX.Y.Z`) remains supported.

- [ ] **Step 2: Run full script test suite and `pnpm lint`**

Run: `pnpm vitest run scripts/ && pnpm lint`
Expected: All script tests PASS, 0 lint warnings/errors.

- [ ] **Step 3: Commit Task 3**

```bash
git add docs/development.md CLAUDE.md docs/superpowers/specs/2026-12-01-ci-release-signing-design.md docs/superpowers/plans/2026-12-01-ci-release-signing.md
git commit -m "docs: document CI release signing with approval gate"
```

---

### Task 4: Configure GitHub Environment `release`, Open & Merge PR, and Hand Off 2-Command Secret Setup

**Files:** None (GitHub API + PR + user terminal commands)

- [ ] **Step 1: Create GitHub Environment `release` with Required Reviewer `zakyirsyaad` and tag policy `v*`**

Using `gh api`:
- Fetch numeric user ID of `zakyirsyaad` (`gh api users/zakyirsyaad --jq .id`).
- `PUT /repos/zakyirsyaad/zorvo/environments/release` with `reviewers: [{ type: "User", id }]` and `deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }`.
- `POST /repos/zakyirsyaad/zorvo/environments/release/deployment-branch-policies` with `{ name: "v*", type: "tag" }`.
- Verify with `gh api repos/zakyirsyaad/zorvo/environments/release`.

- [ ] **Step 2: Push branch, open PR, verify CI passes, and merge to `main`**

- Push `chore/ci-release-signing` branch, open PR via `gh pr create --base main`, wait for CI (`gh pr checks --watch`), merge when green, and fast-forward local `main`.

- [ ] **Step 3: Provide the 2 interactive commands for the maintainer to upload the 2 secrets into Environment `release`**

Provide a bash block for the maintainer to run directly in their terminal (so the AI never reads `~/.tauri/zorvo-updater.key`):
```bash
gh secret set TAURI_SIGNING_PRIVATE_KEY --env release --repo zakyirsyaad/zorvo < ~/.tauri/zorvo-updater.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release --repo zakyirsyaad/zorvo
```
Once the secrets are set, explain how to release `v0.24.1` (either re-point `v0.24.1` to the new `main` or bump to `v0.24.1` / `v0.24.2`) so CI builds, asks for 1 Approve click, and auto-publishes!
