import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign as ed25519Sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckError, keyIdText } from "./check-updater-signing.mjs";
import { ReleaseError, assetNames } from "./release-checks.mjs";
import { SOURCE_REPO } from "./release-github.mjs";
import { main, signReleaseCi } from "./sign-release-ci.mjs";

const TAG = "v0.6.1";
const VERSION = "0.6.1";
const HEAD = "1f2e3d4c5b6a79881f2e3d4c5b6a79881f2e3d4c";
const NAMES = assetNames(VERSION);
const DMG_BYTES = "dmg bytes";
const FAKE_KEY = "untrusted comment: fake key\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n";

function makeKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { keyId: randomBytes(8), privateKey, raw: publicKey.export({ type: "spki", format: "der" }).subarray(-32) };
}

function pubkeyOf(key) {
  const line = Buffer.concat([Buffer.from("Ed"), key.keyId, key.raw]).toString("base64");
  return Buffer.from(`untrusted comment: minisign public key: ${keyIdText(key.keyId)}\n${line}\n`).toString("base64");
}

function signatureOf(key, data, version) {
  const comment = `timestamp:1793016198\tfile:Zorvo.app.tar.gz\tversion:${version}`;
  const signature = ed25519Sign(null, createHash("blake2b512").update(data).digest(), key.privateKey);
  const global = ed25519Sign(null, Buffer.concat([signature, Buffer.from(comment)]), key.privateKey);
  const text = ["untrusted comment: signature from tauri secret key", Buffer.concat([Buffer.from("ED"), key.keyId, signature]).toString("base64"), `trusted comment: ${comment}`, global.toString("base64"), ""].join("\n");
  return Buffer.from(text).toString("base64");
}

let dir;
let key;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "zorvo-sign-ci-test-"));
  key = makeKey();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function makeRoot({ version = VERSION } = {}) {
  const root = join(dir, "repo");
  mkdirSync(join(root, "src-tauri"), { recursive: true });
  const endpoints = [`https://github.com/${SOURCE_REPO}/releases/latest/download/latest.json`];
  writeFileSync(join(root, "src-tauri/tauri.conf.json"), JSON.stringify({ version, identifier: "xyz.zorvo.desktop", plugins: { updater: { pubkey: pubkeyOf(key), endpoints } } }));
  writeFileSync(
    join(root, "CHANGELOG.md"),
    `# Changelog\n\n## [Unreleased]\n\n## [${version}] - 2026-12-01\n\n### Fixed\n\n- Fixed a thing.\n\n[Unreleased]: https://github.com/${SOURCE_REPO}/compare/v${version}...HEAD\n[${version}]: https://github.com/${SOURCE_REPO}/compare/v0.6.0...v${version}\n`,
  );
  return root;
}

function makeBuild({ version = VERSION } = {}) {
  const names = assetNames(version);
  const build = join(dir, "artifact");
  const app = join(dir, "artifact-app");
  mkdirSync(join(app, "Zorvo.app/Contents/MacOS"), { recursive: true });
  writeFileSync(join(app, "Zorvo.app/Contents/Info.plist"), "<plist/>");
  writeFileSync(join(app, "Zorvo.app/Contents/MacOS/zorvo"), `xx${pubkeyOf(key)}xx`);
  mkdirSync(build, { recursive: true });
  spawnSync("tar", ["-czf", join(build, names.package), "-C", app, "Zorvo.app"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  writeFileSync(join(build, names.dmg), DMG_BYTES);
  return build;
}

function makeGh({ state = "none", tag = TAG, tagSha = HEAD, onCall } = {}) {
  const calls = [];
  const uploads = new Map();
  const gh = (args) => {
    const line = args.join(" ");
    calls.push(line);
    onCall?.(line);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (line.includes("/commits/refs/tags/")) return ok(`${tagSha}\n`);
    if (line.includes("--jq .isDraft")) return state === "none" ? { status: 1, stdout: "", stderr: "release not found" } : ok(state === "draft" ? "true" : "false");
    if (line.includes("--jq .url")) return ok(`https://github.com/${SOURCE_REPO}/releases/tag/${tag}\n`);
    if (line.startsWith("release upload")) {
      for (const file of args.filter((arg) => arg.startsWith("/") && existsSync(arg))) uploads.set(basename(file), readFileSync(file));
      return ok();
    }
    if (line.includes("--json assets")) {
      const assets = [...uploads.keys()].map((name, index) => ({ name, apiUrl: `https://api.github.com/repos/${SOURCE_REPO}/releases/assets/${index + 1}` }));
      return ok(JSON.stringify({ assets }));
    }
    return ok();
  };
  return { gh, calls, uploads };
}

function makeDeps({ state = "none", tag = TAG, tagSha = HEAD, signingKey = key, signThrows } = {}) {
  const keyPathsSeen = [];
  const keyModesSeen = [];
  let keyExistedDuringGh = false;
  let signatureChecked = false;
  const fake = makeGh({
    state,
    tag,
    tagSha,
    onCall: () => {
      if (keyPathsSeen.some((p) => existsSync(p))) keyExistedDuringGh = true;
    },
  });
  const logs = [];
  const deps = {
    gh: fake.gh,
    checkSignature: () => {
      signatureChecked = true;
    },
    sign: async ({ keyPath, version, packagePath }) => {
      keyPathsSeen.push(keyPath);
      keyModesSeen.push(statSync(keyPath).mode & 0o777);
      if (signThrows) throw signThrows;
      writeFileSync(`${packagePath}.sig`, signatureOf(signingKey, readFileSync(packagePath), version));
    },
    log: (message) => logs.push(message),
  };
  return {
    deps,
    fake,
    keyPathsSeen,
    keyModesSeen,
    logs,
    keyExistedDuringGh: () => keyExistedDuringGh,
    signatureChecked: () => signatureChecked,
  };
}

describe("signReleaseCi", () => {
  it("signs, verifies, uploads 6 assets to draft, publishes stable release as latest, writes GITHUB_OUTPUT, and removes the temp key file", async () => {
    const ctx = makeDeps();
    const outputFile = join(dir, "github-output.txt");
    const result = await signReleaseCi({
      tag: TAG,
      buildDir: makeBuild(),
      privateKey: FAKE_KEY,
      password: "secret",
      root: makeRoot(),
      outputFile,
      deps: ctx.deps,
    });

    expect(result.url).toBe(`https://github.com/${SOURCE_REPO}/releases/tag/${TAG}`);
    expect(ctx.keyModesSeen).toEqual([0o600]);
    expect(existsSync(ctx.keyPathsSeen[0])).toBe(false);
    expect(ctx.keyExistedDuringGh()).toBe(false);

    expect([...ctx.fake.uploads.keys()].sort()).toEqual([NAMES.package, `${NAMES.package}.sig`, NAMES.dmg, "Zorvo-mac.dmg", "SHA256SUMS.txt", "latest.json"].sort());
    const manifest = JSON.parse(ctx.fake.uploads.get("latest.json").toString("utf8"));
    expect(manifest.version).toBe(VERSION);
    expect(manifest.platforms["darwin-aarch64"].url).toMatch(/^https:\/\/api\.github\.com\/repos\/zakyirsyaad\/zorvo\/releases\/assets\/\d+$/);

    const editCall = ctx.fake.calls.find((c) => c.startsWith(`release edit ${TAG}`) && c.includes("--draft=false"));
    expect(editCall).toBeDefined();
    expect(editCall).toContain("--latest");
    expect(editCall).not.toContain("--prerelease");

    const output = readFileSync(outputFile, "utf8");
    expect(output).toContain(`release_url<<`);
    expect(output).toContain(result.url);
    expect(output).toContain(`release_notes<<`);
    expect(output).toContain("Fixed a thing.");
  });

  it("publishes a prerelease with --prerelease --latest=false", async () => {
    const preTag = "v0.6.1-rc.1";
    const preVer = "0.6.1-rc.1";
    const ctx = makeDeps({ tag: preTag });
    await signReleaseCi({
      tag: preTag,
      buildDir: makeBuild({ version: preVer }),
      privateKey: FAKE_KEY,
      password: "secret",
      root: makeRoot({ version: preVer }),
      deps: ctx.deps,
    });

    const editCall = ctx.fake.calls.find((c) => c.startsWith(`release edit ${preTag}`) && c.includes("--draft=false"));
    expect(editCall).toContain("--prerelease");
    expect(editCall).toContain("--latest=false");
  });

  it("rejects missing or blank TAURI_SIGNING_PRIVATE_KEY before checking artifacts or touching GitHub", async () => {
    const ctx = makeDeps();
    await expect(
      signReleaseCi({
        tag: TAG,
        buildDir: join(dir, "does-not-exist"),
        privateKey: "   \n",
        password: "secret",
        root: makeRoot(),
        deps: ctx.deps,
      }),
    ).rejects.toThrow(ReleaseError);
    expect(ctx.signatureChecked()).toBe(false);
    expect(ctx.fake.calls).toEqual([]);
  });

  it("refuses to publish when the remote tag moved away from expectedSha", async () => {
    const ctx = makeDeps({ tagSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    await expect(
      signReleaseCi({
        tag: TAG,
        buildDir: makeBuild(),
        privateKey: FAKE_KEY,
        password: "secret",
        expectedSha: HEAD,
        root: makeRoot(),
        deps: ctx.deps,
      }),
    ).rejects.toThrow(/now points to aaaaaaa/);
    expect(existsSync(ctx.keyPathsSeen[0])).toBe(false);
    expect(ctx.fake.uploads.size).toBe(0);
    expect(ctx.fake.calls.some((c) => c.startsWith("release create") || c.startsWith("release edit"))).toBe(false);
  });

  it("deletes the temporary key file even when signing throws", async () => {
    const ctx = makeDeps({ signThrows: new ReleaseError("The password is wrong for this updater key.") });
    await expect(
      signReleaseCi({
        tag: TAG,
        buildDir: makeBuild(),
        privateKey: FAKE_KEY,
        password: "wrong",
        root: makeRoot(),
        deps: ctx.deps,
      }),
    ).rejects.toThrow(/password is wrong/);
    expect(ctx.keyPathsSeen).toHaveLength(1);
    expect(existsSync(ctx.keyPathsSeen[0])).toBe(false);
    expect(ctx.fake.calls).toEqual([]);
  });

  it("updates and publishes an existing draft release cleanly", async () => {
    const ctx = makeDeps({ state: "draft" });
    await signReleaseCi({
      tag: TAG,
      buildDir: makeBuild(),
      privateKey: FAKE_KEY,
      password: "secret",
      expectedSha: HEAD,
      root: makeRoot(),
      deps: ctx.deps,
    });
    expect(ctx.fake.calls.some((c) => c.startsWith("release create"))).toBe(false);
    expect(ctx.fake.calls.some((c) => c.startsWith(`release edit ${TAG}`) && c.includes("--draft=false --latest"))).toBe(true);
    expect(ctx.keyExistedDuringGh()).toBe(false);
  });

  it("refuses an already-published release and still deletes the temporary key file", async () => {
    const ctx = makeDeps({ state: "published" });
    await expect(
      signReleaseCi({
        tag: TAG,
        buildDir: makeBuild(),
        privateKey: FAKE_KEY,
        password: "secret",
        root: makeRoot(),
        deps: ctx.deps,
      }),
    ).rejects.toThrow(/already published/);
    expect(ctx.keyPathsSeen).toHaveLength(1);
    expect(existsSync(ctx.keyPathsSeen[0])).toBe(false);
    expect(ctx.fake.uploads.size).toBe(0);
  });

  it("fails before creating a draft when signing produces a wrong-key signature and still deletes the temporary key file", async () => {
    const ctx = makeDeps({ signingKey: makeKey() });
    await expect(
      signReleaseCi({
        tag: TAG,
        buildDir: makeBuild(),
        privateKey: FAKE_KEY,
        password: "secret",
        root: makeRoot(),
        deps: ctx.deps,
      }),
    ).rejects.toThrow(CheckError);
    expect(ctx.keyPathsSeen).toHaveLength(1);
    expect(existsSync(ctx.keyPathsSeen[0])).toBe(false);
    expect(ctx.fake.calls).toEqual([]);
  });
});

describe("main", () => {
  it("returns 2 when required positional arguments are missing", async () => {
    expect(await main([])).toBe(2);
    expect(await main(["v0.6.1"])).toBe(2);
  });

  it("scrubs updater secrets and GitHub tokens from process.env and returns 1 on ReleaseError", async () => {
    const origKey = process.env.TAURI_SIGNING_PRIVATE_KEY;
    const origPass = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
    const origGh = process.env.GH_TOKEN;
    const origGithub = process.env.GITHUB_TOKEN;
    const origPath = process.env.PATH;
    process.env.TAURI_SIGNING_PRIVATE_KEY = "secret-in-process-env";
    process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "pass-in-process-env";
    process.env.GH_TOKEN = "ghs_test_token";
    process.env.GITHUB_TOKEN = "ghs_test_token_2";
    try {
      const code = await main(["v0.6.1", join(dir, "missing")], { TAURI_SIGNING_PRIVATE_KEY: "", GH_TOKEN: "ghs_test_token" });
      expect(code).toBe(1);
      expect(process.env.TAURI_SIGNING_PRIVATE_KEY).toBeUndefined();
      expect(process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD).toBeUndefined();
      expect(process.env.GH_TOKEN).toBeUndefined();
      expect(process.env.GITHUB_TOKEN).toBeUndefined();
    } finally {
      if (origKey !== undefined) process.env.TAURI_SIGNING_PRIVATE_KEY = origKey;
      if (origPass !== undefined) process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = origPass;
      if (origGh !== undefined) process.env.GH_TOKEN = origGh;
      if (origGithub !== undefined) process.env.GITHUB_TOKEN = origGithub;
      process.env.PATH = origPath;
    }
  });
});
