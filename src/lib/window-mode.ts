/** The main window's label (`tauri.conf.json`); popouts send it their actions. */
export const MAIN_WINDOW_LABEL = 'main';

export type WindowMode = { kind: 'main' } | { kind: 'popout'; sessionId: string } | { kind: 'pill' };

/** Same rule the backend uses for ids that end up in window labels and file names. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Popout windows are opened as `index.html?session=<id>&popout=1`. Anything
 * else, including an id that fails validation, is the main window.
 */
export function readWindowMode(search: string): WindowMode {
  const params = new URLSearchParams(search);
  // The computer use pill: `index.html?pill=1`, opened only by the backend.
  if (params.get('pill') === '1') return { kind: 'pill' };
  const sessionId = params.get('session');
  if (params.get('popout') === '1' && sessionId && SESSION_ID_PATTERN.test(sessionId)) {
    return { kind: 'popout', sessionId };
  }
  return { kind: 'main' };
}

export interface ReloadOptions {
  /** Opens on a new session instead of the newest saved one. */
  opensNewSession: boolean;
}

const START_PARAM = 'start';
const NEW_SESSION = 'new';

/** Loads the page again; the main window's page starts over, and its agents end (`end_orphaned_sessions`). */
export function reloadWindow({ opensNewSession }: ReloadOptions): void {
  if (opensNewSession) window.location.search = `?${START_PARAM}=${NEW_SESSION}`;
  else window.location.reload();
}

/** Whether this page was loaded to open on a new session. Asked once: the next reload opens the newest one again. */
export function takeStartsOnNewSession(): boolean {
  if (new URLSearchParams(window.location.search).get(START_PARAM) !== NEW_SESSION) return false;
  window.history.replaceState(null, '', window.location.pathname);
  return true;
}
