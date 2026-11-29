import { findSecretSpans, type SecretSpan } from "./secret-guard";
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

/** Strips ANSI/VT escape sequences and normalizes carriage-return overwrites and backspaces. */
export function stripTerminalAnsi(raw: string): string {
  const cleaned = raw
    .replace(OSC_RE, "")
    .replace(DCS_APC_PM_RE, "")
    .replace(CSI_RE, "")
    .replace(SINGLE_ESC_RE, "")
    .replace(/\r\n/g, "\n")
    .replace(CONTROL_RE, "");

  return cleaned
    .split("\n")
    .map((line) => {
      // A bare `\r` rewrites the current line from column 0 (progress bars, spinners).
      const afterCr = line.includes("\r") ? line.slice(line.lastIndexOf("\r") + 1) : line;
      if (!afterCr.includes("\b")) return afterCr;
      const chars: string[] = [];
      for (const ch of afterCr) {
        if (ch === "\b") chars.pop();
        else chars.push(ch);
      }
      return chars.join("");
    })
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
