#!/usr/bin/env node
// Signs and publishes a release inside the approved GitHub Actions `release` environment.
//
//   node scripts/sign-release-ci.mjs <vX.Y.Z> <build-dir>
//
// Reads TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD from the environment, scrubs them
// immediately so no subprocess other than the pinned Tauri CLI sees them, verifies the downloaded build artifact,
// signs with `scripts/updater-signer` (`npm ci --ignore-scripts`), uploads all 6 assets to a draft release, and
// publishes the release atomically (`latest` for stable tags, `prerelease` for tags with `-`).
//
// Exit codes: 0 done, 1 a check failed, 2 wrong usage.

import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CheckError } from "./check-updater-signing.mjs";
import { releaseNotes } from "./public-docs.mjs";
import { ReleaseError, assetNames, checkArtifact, checkCodeSignature, fail, readConfig } from "./release-checks.mjs";
import { SOURCE_REPO, assetUrl, ensureDraft, publishRelease, remoteTagCommit, runGh, uploadAssets, uploadFile } from "./release-github.mjs";
import { makeLatestJson, signWithTauri, stage } from "./sign-release.mjs";
import { ensureSignerCli, scrubSecrets, withoutProjectDirs } from "./signer-cli.mjs";
import { ManifestError } from "./updater-manifest.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const USAGE = "Usage: node scripts/sign-release-ci.mjs <vX.Y.Z> <build-dir>";

function writeOutput(outputFile, name, value) {
  const delimiter = `EOF_${randomBytes(8).toString("hex")}`;
  appendFileSync(outputFile, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

/** Signs, verifies, uploads to a draft, and publishes `tag` from `buildDir`. */
export async function signReleaseCi({ tag, buildDir, privateKey, password = "", expectedSha, root = ROOT, outputFile, deps }) {
  const { gh, checkSignature, prepareSigner, sign, log } = deps;
  const version = TAG.exec(tag)?.[1];
  if (version === undefined) fail(`The tag "${tag}" must be vMAJOR.MINOR.PATCH, or vMAJOR.MINOR.PATCH-rc.1 for a pre-release.`);
  if (typeof privateKey !== "string" || privateKey.trim() === "") fail("TAURI_SIGNING_PRIVATE_KEY is missing or empty.");
  if (!buildDir || !existsSync(buildDir)) fail(`Build directory does not exist: ${buildDir}`);

  const config = readConfig(join(root, "src-tauri", "tauri.conf.json"));
  if (config.version !== version) fail(`src-tauri/tauri.conf.json says "${config.version}" but the tag is ${tag}.`);
  const notesText = releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), tag);
  if (!notesText) fail(`CHANGELOG.md has no section for ${tag}.`);
  const notes = `${notesText}\n\nDownload **Zorvo-mac.dmg** (Apple Silicon and Intel). See the [user guide](https://github.com/${SOURCE_REPO}#install) to install it, and SHA256SUMS.txt to check the download.\n`;

  checkArtifact({ dir: buildDir, tag, pubkey: config.pubkey });
  log("The build is the DMG and a package that holds only Zorvo.app, with the updater public key inside.");
  checkSignature({ dir: buildDir, tag, identifier: config.identifier });
  log(`The app is signed as a whole under ${config.identifier}, and \`codesign --verify --deep --strict\` passes.`);

  const work = mkdtempSync(join(tmpdir(), "zorvo-sign-release-ci-"));
  try {
    const names = assetNames(version);
    const notesFile = join(work, "notes.md");
    writeFileSync(notesFile, notes);
    const uploadDir = join(work, "upload");
    stage({ buildDir, uploadDir, names });
    const packagePath = join(uploadDir, names.package);

    // Install the pinned signer CLI (if needed) before writing the private key to disk,
    // and remove the key immediately after signing so it never sits on disk during uploads.
    const entry = prepareSigner ? await prepareSigner() : undefined;
    const keyPath = join(work, "updater.key");
    log("Signing the update package...");
    try {
      writeFileSync(keyPath, privateKey, { mode: 0o600 });
      await sign({ keyPath, version, packagePath, password, ...(entry ? { entry } : {}) });
    } finally {
      rmSync(keyPath, { force: true });
    }
    if (!existsSync(`${packagePath}.sig`)) fail("The Tauri CLI wrote no signature.");

    // Verify before touching GitHub so a wrong key or invalid manifest never creates or edits a draft.
    makeLatestJson({ root, work, tag, notes, url: `https://api.github.com/repos/${SOURCE_REPO}/releases/assets/0`, packagePath, config, log });

    if (expectedSha) {
      const tagCommit = remoteTagCommit(gh, { repo: SOURCE_REPO, tag });
      if (tagCommit !== expectedSha) {
        fail(`This run built ${expectedSha.slice(0, 7)}, but ${tag} now points to ${tagCommit.slice(0, 7)} on GitHub. Approve the run for the current tag commit instead.`);
      }
    }

    const prerelease = tag.includes("-");
    ensureDraft(gh, { repo: SOURCE_REPO, tag, notesFile, prerelease });
    uploadAssets(gh, {
      repo: SOURCE_REPO,
      tag,
      files: [names.package, `${names.package}.sig`, names.dmg, "Zorvo-mac.dmg", "SHA256SUMS.txt"].map((name) => join(uploadDir, name)),
    });
    const url = assetUrl(gh, { repo: SOURCE_REPO, tag, name: names.package });
    const latest = makeLatestJson({ root, work, tag, notes, url, packagePath, config, log });
    uploadFile(gh, { repo: SOURCE_REPO, tag, file: latest });

    const releaseUrl = publishRelease(gh, { repo: SOURCE_REPO, tag, prerelease });
    log(`Published ${tag}: ${releaseUrl}`);
    if (outputFile) {
      writeOutput(outputFile, "release_url", releaseUrl);
      writeOutput(outputFile, "release_notes", notes);
    }
    return { url: releaseUrl, notes };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Runs the CLI entrypoint and returns the exit code. */
export async function main(argv, env = process.env) {
  if (argv.length !== 2 || !argv[0] || !argv[1]) {
    console.error(USAGE);
    return 2;
  }
  const [tag, buildDir] = argv;
  const privateKey = env.TAURI_SIGNING_PRIVATE_KEY ?? "";
  const password = env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "";
  const ghToken = env.GH_TOKEN ?? env.GITHUB_TOKEN ?? "";
  const expectedSha = env.GITHUB_SHA;
  const outputFile = env.GITHUB_OUTPUT;
  // Scrub updater secrets, GitHub tokens, and project PATH entries before spawning npm, tar, or codesign.
  process.env.PATH = withoutProjectDirs(process.env.PATH, ROOT);
  scrubSecrets(process.env);
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;

  const log = (message) => console.log(message);
  const gh = (ghArgs, options = {}) => runGh(ghArgs, { ...options, env: ghToken ? { ...process.env, GH_TOKEN: ghToken } : process.env });
  const deps = {
    gh,
    checkSignature: checkCodeSignature,
    prepareSigner: () => ensureSignerCli(ROOT, log),
    sign: async (options) => signWithTauri(options),
    log,
  };
  try {
    await signReleaseCi({ tag, buildDir, privateKey, password, expectedSha, root: ROOT, outputFile, deps });
    return 0;
  } catch (error) {
    if (!(error instanceof ReleaseError || error instanceof CheckError || error instanceof ManifestError)) throw error;
    console.error(`error: ${error.message}`);
    return 1;
  }
}

function isEntryPoint() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2));
}
