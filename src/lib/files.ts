import { invoke } from "@tauri-apps/api/core";
import { parseFileContent, type FileContent } from "./file-content";

/** One child of a workspace folder, as `list_directory` returns it. */
export interface DirEntryInfo {
  name: string;
  /** Path from the workspace root, `/`-separated; `""` is the root itself. */
  relativePath: string;
  isDir: boolean;
}

/** Loaded listings keyed by folder relative path (`""` for the root). */
export type ChildrenByFolder = Readonly<Record<string, readonly DirEntryInfo[]>>;

export const ROOT_FOLDER = "";

/** The most entries `list_directory` returns for one folder; a longer listing comes back cut, with no other sign. */
export const MAX_FOLDER_ENTRIES = 2000;

function isDirEntryInfo(value: unknown): value is DirEntryInfo {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === "string" &&
    typeof candidate.relativePath === "string" &&
    typeof candidate.isDir === "boolean"
  );
}

/** Validates a `list_directory` response; throws when it is not a list of entries. */
export function parseDirEntries(value: unknown): DirEntryInfo[] {
  if (!Array.isArray(value) || !value.every(isDirEntryInfo)) {
    throw new Error("Unexpected folder listing from the backend");
  }
  return value;
}

export async function listDirectory(root: string, relative: string): Promise<DirEntryInfo[]> {
  return parseDirEntries(await invoke("list_directory", { root, relative }));
}

/** Reads a workspace file for the read-only viewer: text, or why it is not shown. */
export async function readWorkspaceFile(root: string, relative: string): Promise<FileContent> {
  return parseFileContent(await invoke("read_workspace_file", { root, relative }));
}

/**
 * The bytes of an image or a PDF the viewer was told it can show (`read_workspace_preview`). The backend
 * answers with raw bytes, an ArrayBuffer; anything else is an error, not a guess.
 */
export async function readWorkspacePreview(root: string, relative: string): Promise<Uint8Array<ArrayBuffer>> {
  const bytes: unknown = await invoke("read_workspace_preview", { root, relative });
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (bytes instanceof Uint8Array) return new Uint8Array(bytes);
  throw new Error("Unexpected file contents from the backend");
}

/** Opens a workspace file with the platform's default application. */
export async function openWorkspacePath(root: string, relative: string): Promise<void> {
  await invoke("open_path", { root, relative });
}

export function joinWorkspacePath(root: string, relativePath: string): string {
  return `${root.replace(/\/+$/, "")}/${relativePath}`;
}

/** Parent folders of `relativePath`, top-down: `"a/b/c"` → `["a", "a/b"]`. */
export function ancestorPaths(relativePath: string): string[] {
  const segments = relativePath.split("/").slice(0, -1);
  return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
}

/**
 * Paths to show for a filter: loaded entries whose name contains the query,
 * plus their parent folders. Returns null when the query is blank.
 */
export function filterVisiblePaths(children: ChildrenByFolder, query: string): Set<string> | null {
  const needle = query.trim().toLowerCase();
  if (needle === "") return null;

  const matches = Object.values(children)
    .flat()
    .filter((entry) => entry.name.toLowerCase().includes(needle));
  return new Set(matches.flatMap((entry) => [...ancestorPaths(entry.relativePath), entry.relativePath]));
}

/** Message text from a rejected `invoke`, which rejects with a plain string. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
