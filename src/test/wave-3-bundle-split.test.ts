// @vitest-environment node
import { join } from "node:path";
import { build, type Rolldown } from "vite";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const BUILD_TIMEOUT_MS = 120_000;

async function buildChunks(): Promise<Rolldown.OutputChunk[]> {
  const result = await build({
    root: ROOT,
    configFile: join(ROOT, "vite.config.ts"),
    mode: "production",
    logLevel: "silent",
    build: { write: false },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[];
  return outputs.flatMap((output) => output.output).filter((item): item is Rolldown.OutputChunk => item.type === "chunk");
}

function chunkContaining(chunks: Rolldown.OutputChunk[], fragment: string): Rolldown.OutputChunk | undefined {
  return chunks.find((chunk) => Object.keys(chunk.modules).some((id) => id.includes(fragment)));
}

describe("Wave 3 bundle code-splitting", () => {
  it(
    "splits xterm, secondary window roots, and heavy secondary views out of the entry and App chunks",
    async () => {
      const chunks = await buildChunks();
      const entry = chunks.find((chunk) => chunk.isEntry);
      expect(entry).toBeDefined();
      const entryModules = Object.keys(entry!.modules);

      // Secondary window roots must not be bundled into the entry chunk.
      expect(entryModules.some((id) => id.endsWith("/src/components/computer-use/ComputerUsePill.tsx"))).toBe(false);
      expect(entryModules.some((id) => id.endsWith("/src/components/PopoutApp.tsx"))).toBe(false);
      expect(entryModules.some((id) => id.endsWith("/src/App.tsx"))).toBe(false);

      const appChunk = chunkContaining(chunks, "/src/App.tsx");
      expect(appChunk).toBeDefined();
      const appModules = Object.keys(appChunk!.modules);

      // @xterm/xterm (~420 kB) must never sit in the entry chunk or main App chunk.
      expect(entryModules.some((id) => id.includes("@xterm/xterm"))).toBe(false);
      expect(appModules.some((id) => id.includes("@xterm/xterm"))).toBe(false);
      const xtermChunk = chunkContaining(chunks, "@xterm/xterm");
      expect(xtermChunk).toBeDefined();
      expect(xtermChunk!.isEntry).toBe(false);

      // Heavy secondary views must live in async chunks outside the App chunk.
      for (const moduleSuffix of [
        "/src/components/settings/SettingsPage.tsx",
        "/src/components/Onboarding.tsx",
        "/src/components/artifacts/ArtifactsPanel.tsx",
        "/src/components/artifacts/ArtifactGallery.tsx",
        "/src/components/changes/DiffView.tsx",
        "/src/components/browser/BrowserPanel.tsx",
        "/src/components/compare/CompareRunPanel.tsx",
      ]) {
        expect(entryModules.some((id) => id.endsWith(moduleSuffix)), `${moduleSuffix} in entry`).toBe(false);
        expect(appModules.some((id) => id.endsWith(moduleSuffix)), `${moduleSuffix} in App chunk`).toBe(false);
        expect(chunkContaining(chunks, moduleSuffix), `${moduleSuffix} emitted`).toBeDefined();
      }
    },
    BUILD_TIMEOUT_MS,
  );
});
