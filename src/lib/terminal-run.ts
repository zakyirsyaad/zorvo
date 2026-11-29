/** Custom events between chat shell code blocks and the main window's Terminal panel. */
export const TERMINAL_RUN = "zorvo:terminal-run";
export const TERMINAL_FOCUS = "zorvo:terminal-focus";

export interface TerminalRunDetail {
  command: string;
  execute: boolean;
  onLaunched?: (terminalId: string) => void;
}

export interface TerminalFocusDetail {
  terminalId: string;
}

const RUNNABLE_SHELL_LANGS = new Set(["bash", "sh", "zsh", "shell", "console", "shellsession"]);
const PROMPT_STRIP_LANGS = new Set(["console", "shellsession"]);

const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";

export function isRunnableShellLanguage(lang: string | undefined): boolean {
  if (!lang) return false;
  return RUNNABLE_SHELL_LANGS.has(lang.trim().toLowerCase());
}

export function isSingleLineCommand(code: string): boolean {
  const trimmed = code.trim();
  return trimmed.length > 0 && !trimmed.includes("\n") && !trimmed.includes("\r");
}

/** Trims a shell snippet and strips a single leading `$ ` prompt on console/shellsession snippets. */
export function prepareShellCommand(code: string, lang: string | undefined): string {
  const trimmed = code.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return "";
  const normalizedLang = lang?.trim().toLowerCase() ?? "";
  if (PROMPT_STRIP_LANGS.has(normalizedLang) && !trimmed.includes("\n") && trimmed.startsWith("$ ")) {
    return trimmed.slice(2).trimStart();
  }
  return trimmed;
}

/** Encodes a command for PTY stdin: single-line executes (`\r`), multi-line uses bracketed paste without Enter. */
export function formatTerminalPayload(command: string, execute: boolean): string {
  const normalized = command.replace(/\r\n/g, "\n").trim();
  if (execute) return `${normalized}\r`;
  return `${BRACKETED_PASTE_START}${normalized}${BRACKETED_PASTE_END}`;
}

export function requestTerminalRun(
  command: string,
  options: { execute: boolean; onLaunched?: (terminalId: string) => void },
): void {
  const detail: TerminalRunDetail = {
    command,
    execute: options.execute,
    ...(options.onLaunched ? { onLaunched: options.onLaunched } : {}),
  };
  window.dispatchEvent(new CustomEvent<TerminalRunDetail>(TERMINAL_RUN, { detail }));
}

export function requestTerminalFocus(terminalId: string): void {
  window.dispatchEvent(new CustomEvent<TerminalFocusDetail>(TERMINAL_FOCUS, { detail: { terminalId } }));
}
