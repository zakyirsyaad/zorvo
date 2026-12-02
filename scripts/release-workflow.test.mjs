import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assetNames } from "./release-checks.mjs";
import { BUILD_ARTIFACT } from "./release-github.mjs";

// The Release workflow runs three isolated jobs: `macos` builds with only the optional Apple secrets and a one-off
// updater key, `sign` runs inside the approved `release` environment (no `pnpm install` or Cargo build) to verify,
// sign with the pinned `scripts/updater-signer` CLI, and publish, and `notify` posts stable releases to Discord with
// empty permissions and no checkout. These tests read the YAML as text and fail if any job crosses its boundary.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");

/** The workflow text without comment lines, so a word in a comment never counts as code. */
const withoutComments = (text) => text.replace(/^[ \t]*#.*$/gm, "");
const code = withoutComments(WORKFLOW);

/** `jobs:` split into `{ id: text }`, by the two-space keys under it. */
function jobsOf(text) {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length);
  const parts = body.split(/^ {2}([a-z][\w-]*):[ \t]*$/m);
  const jobs = {};
  for (let i = 1; i < parts.length; i += 2) jobs[parts[i]] = parts[i + 1];
  return jobs;
}

/** A job's steps, split at the `- ` of each step (six spaces in). */
const stepsOf = (job) => job.split(/^ {6}- /m).slice(1).map((step) => `- ${step}`);
const secretsOf = (text) => [...withoutComments(text).matchAll(/secrets\s*\.\s*([A-Za-z0-9_]+)/g)].map((match) => match[1].toUpperCase());

const jobs = jobsOf(WORKFLOW);
const macosCode = withoutComments(jobs.macos ?? "");
const signCode = withoutComments(jobs.sign ?? "");
const notifyCode = withoutComments(jobs.notify ?? "");

describe("the workflow's jobs and trigger", () => {
  it("runs only on pushed version tags with read-only top-level permissions", () => {
    const onBlock = code.slice(code.indexOf("\non:\n") + 1).split(/\n(?=\S)/)[0];
    expect(onBlock.replace(/\s+/g, " ").trim()).toBe('on: push: tags: ["v*"]');
    expect(code).toMatch(/^permissions:\n {2}contents: read\n/m);
  });

  it("has exactly three isolated jobs: macos, sign, and notify", () => {
    expect(Object.keys(jobs)).toEqual(["macos", "sign", "notify"]);
  });
});

describe("macos build job isolation", () => {
  it("has no environment, no needs, and no elevated permissions", () => {
    expect(macosCode).not.toMatch(/^\s+(?:needs|environment|permissions):/m);
  });

  it("reads only Apple signing secrets, never the updater key or Discord webhook", () => {
    const secrets = secretsOf(jobs.macos);
    expect(secrets.length).toBeGreaterThan(0);
    for (const name of secrets) expect(name).toMatch(/^APPLE_/);
    expect(macosCode).not.toMatch(/secrets\s*\.\s*(?:TAURI_SIGNING_PRIVATE_KEY|RELEASES_TOKEN|DISCORD_RELEASES_WEBHOOK)/i);
  });

  it("gives the build no token and no way to publish a release", () => {
    expect(macosCode).not.toMatch(/\b(?:tagName|releaseId|releaseDraft|uploadUpdaterJson|GITHUB_TOKEN|GH_TOKEN|github\.token)\b/);
    expect(macosCode).not.toMatch(/\bgh (?:release|api|run)\b/);
  });
});

describe("sign job isolation", () => {
  it("waits for macos, runs in the release environment, and holds contents: write only there", () => {
    expect(signCode).toMatch(/^ {4}needs: macos\n/m);
    expect(signCode).toMatch(/^ {4}environment: release\n/m);
    expect(signCode).toMatch(/^ {4}permissions:\n {6}contents: write\n/m);
    expect(signCode).not.toMatch(/^\s+(?!contents:)[a-z-]+: (?:write|admin)\s*$/m);
  });

  it("never runs pnpm or cargo next to the updater key, keeps checkout credential-free, and keeps expressions out of run scripts", () => {
    expect(signCode).not.toMatch(/\b(?:pnpm|cargo)\b/);
    expect(signCode).toContain("actions/download-artifact@");
    expect(signCode).toContain("node scripts/sign-release-ci.mjs");
    expect(signCode).toContain("persist-credentials: false");
    for (const line of (jobs.sign ?? "").split("\n").filter((l) => /^\s+run:/.test(l))) {
      expect(line).not.toContain("${{");
    }
  });

  it("reads only the updater key and password secrets by exact name", () => {
    expect(secretsOf(jobs.sign ?? "").sort()).toEqual(["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]);
    expect(code).not.toMatch(/secrets\[|toJSON\(\s*secrets|secrets:\s*inherit/);
  });
});

describe("notify job isolation", () => {
  it("runs only after sign for stable releases, with empty permissions and no actions or project code", () => {
    expect(notifyCode).toMatch(/^ {4}needs: sign\n/m);
    expect(notifyCode).toMatch(/^ {4}if: \$\{\{ !contains\(github\.ref_name, '-'\) \}\}\n/m);
    expect(notifyCode).toMatch(/^ {4}permissions: \{\}\n/m);
    expect(notifyCode).not.toMatch(/^\s+-?\s*uses:/m);
    for (const word of ["actions/checkout", "pnpm", "npm ", "node "]) expect(notifyCode).not.toContain(word);
  });

  it("reads only DISCORD_RELEASES_WEBHOOK, exits cleanly when unset, and keeps expressions out of scripts", () => {
    expect(secretsOf(jobs.notify ?? "")).toEqual(["DISCORD_RELEASES_WEBHOOK"]);
    expect(notifyCode).toContain('[ -z "$WEBHOOK" ]');
    const allowed = [
      /^[ \t]+[A-Z_]+: \$\{\{ [^}]+ \}\}$/,
      /^[ \t]+if: \$\{\{ !contains\(github\.ref_name, '-'\) \}\}$/,
    ];
    for (const line of (jobs.notify ?? "").split("\n").filter((l) => l.includes("${{"))) {
      expect(allowed.some((pattern) => pattern.test(line)), `expression outside env: ${line.trim()}`).toBe(true);
    }
  });
});

describe("the one-off key", () => {
  it("is made on the runner and used by the build, so `tauri build` runs without the real key", () => {
    expect(macosCode).toContain('pnpm tauri signer generate --ci --write-keys "$RUNNER_TEMP/one-off.key"');
    expect(macosCode).toContain("TAURI_SIGNING_PRIVATE_KEY: ${{ runner.temp }}/one-off.key");
  });

  it("is not handed on in the artifact", () => {
    const upload = stepsOf(jobs.macos).find((step) => step.includes("actions/upload-artifact"));
    expect(upload).toContain("path: ${{ runner.temp }}/release-build/");
    expect(macosCode.split("one-off.key").length - 1).toBe(2);
  });
});

describe("what it hands on", () => {
  const upload = withoutComments(stepsOf(jobs.macos).find((step) => step.includes("actions/upload-artifact")));

  it("is the artifact scripts/sign-release.mjs downloads, and a new run may replace the one of an earlier try", () => {
    expect(upload).toContain(`name: ${BUILD_ARTIFACT}`);
    expect(upload).toContain("overwrite: true");
    expect(upload).toContain("if-no-files-found: error");
  });

  it("holds the DMG and the package under the names scripts/release-checks.mjs expects", () => {
    const names = assetNames("${version}");
    expect(macosCode).toContain(`"$RUNNER_TEMP/release-build/${names.package}"`);
    expect(macosCode).toContain(`"$RUNNER_TEMP/release-build/${names.dmg}"`);
  });

  it("is kept long enough to sign a release when it suits", () => {
    expect(Number(/retention-days: (\d+)/.exec(upload)?.[1])).toBeGreaterThanOrEqual(14);
  });
});

describe("before the build", () => {
  it("fails in seconds on a tag that does not match the app, or has no changelog section", () => {
    expect(macosCode).toContain("Check the tag matches the app version");
    expect(macosCode).toContain('node scripts/public-docs.mjs notes CHANGELOG.md "$TAG"');
    const steps = stepsOf(jobs.macos).map(withoutComments);
    const cheap = steps.findIndex((step) => step.includes("public-docs.mjs notes"));
    const build = steps.findIndex((step) => step.includes("tauri-apps/tauri-action"));
    expect(cheap).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(cheap);
  });

  it("is named release.yml, which scripts/release-github.mjs looks the run up by", () => {
    expect(readFileSync(join(ROOT, "scripts/release-github.mjs"), "utf8")).toContain('"release.yml"');
  });
});

// macOS keys a folder or App Management grant to the app's bundle identifier and checks the code requirement stored
// with it against the bundle on disk. An unsealed bundle (the linker's signature on the executable alone) never
// matches, so the prompts come back. Signing the whole bundle ad-hoc seals it under the bundle identifier. The Tauri
// bundler reads `APPLE_SIGNING_IDENTITY` before this setting (tauri-cli `interface/rust.rs`), so a real identity,
// once the workflow exports one, still wins.
describe("the app's code signature", () => {
  const config = JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));

  it("is an ad-hoc signature of the whole bundle unless a real identity is given", () => {
    expect(config.bundle.macOS.signingIdentity).toBe("-");
  });

  it("keeps the hardened runtime on, which notarizing needs once a real identity is used", () => {
    // Launched with it on and no entitlements: the window opens, an agent starts and the Terminal tab starts a shell.
    expect(config.bundle.macOS.hardenedRuntime).toBe(true);
  });

  it("is signed under the bundle identifier, which TCC keys its grants by", () => {
    expect(config.identifier).toBe("xyz.zorvo.desktop");
  });

  it("gets a real identity from APPLE_SIGNING_IDENTITY only when that secret is set", () => {
    expect(code).toContain("APPLE_SIGNING_IDENTITY: ${{ secrets.APPLE_SIGNING_IDENTITY }}");
    expect(code).toContain('if [ -n "$value" ]; then');
  });
});

describe("pinning", () => {
  it("pins every action to a commit", () => {
    const uses = [...code.matchAll(/^\s*(?:- )?uses: (\S+)/gm)].map((match) => match[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).toMatch(/@[0-9a-f]{40}$/);
  });
});
