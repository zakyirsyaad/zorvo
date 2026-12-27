/** Why a session of the removed Private mode takes no message: continuing it would send it to an ordinary provider. */
export const OLD_PRIVATE_SESSION_NOTE = 'Private mode was removed, so this session can only be read.';

/** The backend's refusal to open a session it recorded as private. */
export function isOldPrivateError(error: unknown): boolean {
  return (error instanceof Error ? error.message : String(error)) === 'private_session';
}
