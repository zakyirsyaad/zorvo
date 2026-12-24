import { entropyBitsPerChar, findSecretSpans, isExpressionValue, type SecretSpan } from "./secret-guard";
import { tabLabel } from "./terminal-labels";
import type { WorkspaceTerminalTab } from "../hooks/useWorkspaceTerminals";

export const DEFAULT_TERMINAL_LINES = 200;
export const MAX_TERMINAL_LINES = 500;
export const MAX_TERMINAL_OUTPUT_CHARS = 16_000;

/* eslint-disable no-control-regex */
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const DCS_APC_PM_RE = /\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)/g;
const CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const SINGLE_ESC_RE = /\x1b[@-Z\\-_]|\x1b[()][A-Za-z0-9]/g;
const CONTROL_RE = /[\x00-\x07\x0b\x0c\x0e-\x1f\x7f]/g;
/* eslint-enable no-control-regex */

/** How zsh goes on to the next row when a typed line reaches the window's edge: a space, then the next row's first character twice. */
const ZSH_WRAP_RE = / \r([^\r])\r\1/gu;
/** How bash does it. A progress line drawn again can look the same. */
const POSSIBLE_WRAP_RE = / \r|([^\r])\r\1/gu;

function eraseBackspaces(line: string): string {
  if (!line.includes("\b")) return line;
  const chars: string[] = [];
  for (const ch of line) {
    if (ch !== "\b") chars.push(ch);
    else if (chars[chars.length - 1] !== "\r") chars.pop();
  }
  return chars.join("");
}

/** What a line shows once its carriage returns are done. */
function shownLine(raw: string): string {
  // The `\r`s that end a line overwrite nothing: zsh ends an entered line with `\r\r\n`.
  const line = eraseBackspaces(raw).replace(/\r+$/, "").replace(ZSH_WRAP_RE, "$1");
  if (!line.includes("\r")) return line;
  // A secret typed over the window's edge must be seen whole: its last row alone has no name to redact it by.
  const joined = line.replace(POSSIBLE_WRAP_RE, "$1");
  const kept = redactTerminalSecrets(joined).redactedCount > 0 ? joined : line;
  // Any other `\r` rewrites the line from column 0 (progress bars, spinners).
  return kept.slice(kept.lastIndexOf("\r") + 1);
}

/** Strips ANSI/VT escape sequences and normalizes carriage-return overwrites and backspaces. */
export function stripTerminalAnsi(raw: string): string {
  return raw
    .replace(OSC_RE, "")
    .replace(DCS_APC_PM_RE, "")
    .replace(CSI_RE, "")
    .replace(SINGLE_ESC_RE, "")
    .replace(CONTROL_RE, "")
    .split("\n")
    .map(shownLine)
    .join("\n");
}

interface RedactSpan {
  start: number;
  end: number;
  kind: string;
}

/**
 * Redacts secrets from terminal output before returning it to an agent:
 * - Full PEM private key blocks (through END or end-of-tail if truncated)
 * - `Authorization: Bearer <token>` headers
 * - JSON secret fields (`"api_key"`, `"token"`, `"secret"`, `"password"`, `"private_key"`)
 * - Labeled 64-hex private keys (`Private Key: 0x...`) without touching 40-hex public addresses
 * - All patterns from `secret-guard.ts` (`findSecretSpans`)
 * - `NAME=value` anywhere on a line, for names ending in KEY, SECRET, TOKEN or PASSWORD
 * - The password in a `scheme://user:password@host` URL
 */
export function redactTerminalSecrets(text: string): { text: string; redactedCount: number } {
  const spans: RedactSpan[] = [];

  // 1. Full PEM private key blocks (including truncated blocks at end of buffer).
  const pemRe =
    /-----BEGIN (?:PGP |[A-Z0-9]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:PGP |[A-Z0-9]+ )?PRIVATE KEY(?: BLOCK)?-----|$)/g;
  for (const m of text.matchAll(pemRe)) {
    const start = m.index ?? 0;
    spans.push({ start, end: start + m[0].length, kind: "Private key" });
  }

  // 2. Authorization: Bearer <token>
  const bearerRe = /\b(Authorization:\s*Bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi;
  for (const m of text.matchAll(bearerRe)) {
    const start = (m.index ?? 0) + m[1].length;
    spans.push({ start, end: start + m[2].length, kind: "Bearer token" });
  }

  // 3. JSON secret fields: "api_key": "...", "token": "...", "secret": "...", "password": "...", "private_key": "..."
  const jsonSecretRe =
    /("(?:[A-Za-z0-9_-]*(?:api[_-]?key|secret|token|password|private[_-]?key))"\s*:\s*")([^"\n]{8,})(")/gi;
  for (const m of text.matchAll(jsonSecretRe)) {
    const start = (m.index ?? 0) + m[1].length;
    spans.push({ start, end: start + m[2].length, kind: "Secret" });
  }

  // 4. Labeled 64-hex private keys (e.g. `Private Key: 0x...` or `private_key=0x...`).
  const labeledHexKeyRe = /\b(private[_\s-]*key\s*[:=]\s*["']?)(0x[0-9a-fA-F]{64}|[0-9a-fA-F]{64})\b/gi;
  for (const m of text.matchAll(labeledHexKeyRe)) {
    const start = (m.index ?? 0) + m[1].length;
    spans.push({ start, end: start + m[2].length, kind: "Private key" });
  }

  // 5. All shared patterns from secret-guard.ts.
  for (const span of findSecretSpans(text) as SecretSpan[]) {
    spans.push({ start: span.start, end: span.end, kind: span.kind });
  }

  // 6. NAME=value anywhere on a line: the shared rule reads .env files, so it wants the name at the
  // start of the line, where a terminal has its prompt.
  const assignedRe =
    /(?<![A-Za-z0-9_])([A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD))=(?![=>])(?:"([^"\n]{8,})|'([^'\n]{8,})|(\S{8,}))/gi;
  for (const m of text.matchAll(assignedRe)) {
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (isExpressionValue(value) || value.startsWith("$(")) continue;
    // `key="row-title"` and `sortKey=name` are code, not a shell variable.
    if (/[kK]ey$/.test(m[1]) && entropyBitsPerChar(value) < 3.5) continue;
    const end = (m.index ?? 0) + m[0].length;
    spans.push({ start: end - value.length, end, kind: "Secret" });
  }

  // 7. The password in a connection URL.
  for (const m of text.matchAll(/(:\/\/[^\s:/@]*:)([^\s/"'<>`]+)(?=@)/g)) {
    const start = (m.index ?? 0) + m[1].length;
    spans.push({ start, end: start + m[2].length, kind: "Password" });
  }

  if (spans.length === 0) return { text, redactedCount: 0 };

  // Merge overlapping spans (preferring earlier/wider spans like full PEM over PEM header).
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: RedactSpan[] = [];
  for (const span of spans) {
    const prev = merged[merged.length - 1];
    if (prev && span.start < prev.end) {
      if (span.end > prev.end) prev.end = span.end;
      continue;
    }
    merged.push({ ...span });
  }

  let out = "";
  let cursor = 0;
  for (const span of merged) {
    out += text.slice(cursor, span.start);
    out += `[redacted: ${span.kind}]`;
    cursor = span.end;
  }
  out += text.slice(cursor);
  return { text: out, redactedCount: merged.length };
}

export interface FormatTerminalReadInput {
  tabLabel: string;
  status: string;
  otherTabs: readonly string[];
  rawOutput: string;
  lines?: number;
}

export function formatTerminalReadResult({
  tabLabel,
  status,
  otherTabs,
  rawOutput,
  lines = DEFAULT_TERMINAL_LINES,
}: FormatTerminalReadInput): string {
  const maxLines = Math.min(Math.max(1, Math.floor(lines)), MAX_TERMINAL_LINES);
  const stripped = stripTerminalAnsi(rawOutput);
  const allLines = stripped.split("\n");
  while (allLines.length > 0 && allLines[allLines.length - 1].trim() === "") {
    allLines.pop();
  }

  let truncatedByLines = false;
  let selected = allLines;
  if (allLines.length > maxLines) {
    selected = allLines.slice(-maxLines);
    truncatedByLines = true;
  }

  let body = selected.join("\n");
  let truncatedByChars = false;
  if (body.length > MAX_TERMINAL_OUTPUT_CHARS) {
    body = body.slice(-MAX_TERMINAL_OUTPUT_CHARS);
    truncatedByChars = true;
  }

  const { text: safeBody, redactedCount } = redactTerminalSecrets(body);

  const notes: string[] = [];
  if (otherTabs.length > 0) notes.push(`other tabs: ${otherTabs.join(", ")}`);
  if (truncatedByLines || truncatedByChars) notes.push(`showing tail (last ${maxLines} lines max)`);
  if (redactedCount > 0) {
    notes.push(`${redactedCount} ${redactedCount === 1 ? "secret" : "secrets"} redacted`);
  }

  const header = `Terminal ${tabLabel} (${status})${notes.length > 0 ? ` — ${notes.join("; ")}` : ""}`;
  return safeBody.trim().length > 0 ? `${header}\n\n${safeBody}` : `${header}\n\n(no output yet)`;
}

export function readFolderTerminal(
  tabs: readonly WorkspaceTerminalTab[],
  activeTab: WorkspaceTerminalTab | undefined,
  snapshot: (id: string) => string,
  args: { terminal?: string; lines?: number },
): { ok: boolean; text: string } {
  if (tabs.length === 0) {
    return {
      ok: true,
      text: "No terminal is open in this folder. Put a shell command in your reply so the user can run it with the Run button, or ask them to open the Terminal tab.",
    };
  }

  let target: WorkspaceTerminalTab | undefined;
  const wanted = args.terminal?.trim();
  if (wanted) {
    const wantedLower = wanted.toLowerCase();
    target = tabs.find(
      (tab) => tab.id === wanted || tabLabel(tab.shell, tab.number).toLowerCase() === wantedLower,
    );
    if (!target) {
      const available = tabs.map((tab) => `${tabLabel(tab.shell, tab.number)} (${tab.id})`).join(", ");
      return {
        ok: false,
        text: `No terminal named "${wanted}" in this folder. Open terminals: ${available}.`,
      };
    }
  } else {
    target = activeTab ?? tabs[tabs.length - 1];
  }

  const label = tabLabel(target.shell, target.number);
  const otherTabs = tabs
    .filter((tab) => tab.id !== target.id)
    .map((tab) => `${tabLabel(tab.shell, tab.number)} (${tab.status === "live" ? "running" : "exited"})`);
  return {
    ok: true,
    text: formatTerminalReadResult({
      tabLabel: label,
      status: target.status === "live" ? "running" : "exited",
      otherTabs,
      rawOutput: snapshot(target.id),
      ...(args.lines !== undefined ? { lines: args.lines } : {}),
    }),
  };
}
