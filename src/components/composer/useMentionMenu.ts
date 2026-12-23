import { useMemo, useRef, useState } from 'react';
import { matchFiles, mentionAt, type MentionQuery } from '../../lib/mentions';
import type { MentionAgent } from './MentionMenu';

/** Where @-mentions come from: a workspace and how to list its files. */
export interface MentionSource {
  /** The workspace folder; mentioned files are inserted as paths inside it. */
  root: string;
  /** The workspace's files relative to `root`; it rejects when they cannot be read, which is the caller's to report. */
  loadFiles: () => Promise<string[]>;
}

export interface MentionMenuState {
  /** The @word being typed, or null when there is none. */
  mention: MentionQuery | null;
  /** The agents offered for an @ at the very start of the message. */
  agents: readonly MentionAgent[];
  /** The files offered for it. */
  files: string[];
  /** Follows the prompt's text and caret. */
  update: (text: string, caret: number) => void;
  close: () => void;
}

/**
 * The @-mention list: the workspace's files are read each time the list opens, since an agent adds
 * files as it works, and filtered as the user types. The last files read stay in the list until the
 * new ones arrive, and when a read fails. Agents are offered only for an @ at the start, since a
 * delegation is the whole message.
 */
export function useMentionMenu(
  source: MentionSource | undefined,
  agents: readonly MentionAgent[] = [],
): MentionMenuState {
  const [mention, setMention] = useState<MentionQuery | null>(null);
  // Kept per workspace: a list that arrives late for one cannot replace another's.
  const [listings, setListings] = useState<Readonly<Record<string, string[]>>>({});
  // The workspace read for the list that is open now; null while it is closed.
  const openRootRef = useRef<string | null>(null);
  const readCountRef = useRef(0);
  const shownReadRef = useRef(new Map<string, number>());

  const readFiles = ({ root, loadFiles }: MentionSource) => {
    const read = ++readCountRef.current;
    loadFiles().then(
      (files) => {
        // A slow answer never replaces the one to a later question.
        if ((shownReadRef.current.get(root) ?? 0) > read) return;
        shownReadRef.current.set(root, read);
        setListings((prev) => ({ ...prev, [root]: files }));
      },
      () => {},
    );
  };

  const close = () => {
    openRootRef.current = null;
    setMention(null);
  };

  const update = (text: string, caret: number) => {
    const found = source || agents.length > 0 ? mentionAt(text, caret) : null;
    if (!found) {
      close();
      return;
    }
    setMention(found);
    if (!source || openRootRef.current === source.root) return;
    openRootRef.current = source.root;
    readFiles(source);
  };

  const listing = source ? listings[source.root] : undefined;
  const query = mention?.query;
  const files = useMemo(() => (listing && query !== undefined ? matchFiles(listing, query) : []), [listing, query]);
  const matchedAgents =
    mention !== null && mention.start === 0
      ? agents.filter((agent) => agent.name.toLowerCase().includes(mention.query.toLowerCase()))
      : [];
  return { mention, agents: matchedAgents, files, update, close };
}
