import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type SetStateAction } from "react";
import { ArrowUp, ListPlus, Paperclip, Repeat, ShieldAlert, Square } from "lucide-react";
import { CompareModelStatus } from "./composer/CompareModelStatus";
import type { CompareModelControl } from "../lib/compare-models";
import { AgentTile } from "./ui/AgentTile";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";
import { OptionDropdown } from "./composer/OptionDropdown";
import { MoreControls } from "./composer/MoreControls";
import { splitControls } from "../lib/composer-overflow";
import { useAfter } from "../hooks/useAfter";
import { AgentChipRow, type AgentChipRowProps } from "./composer/AgentChipRow";
import { SessionAgentPicker, type SessionAgentPickerProps } from "./composer/SessionAgentPicker";
import { JOINED_MODEL_CHIP } from "./composer/chip-style";
import type { FolderControl } from "./composer/FolderPicker";
import { DraftChips } from "./composer/DraftChips";
import { appendAttachments, formatAttachmentPath, withAttachments } from "../lib/attachments";
import { joinWorkspacePath } from "../lib/files";
import { MentionMenu, agentListId, fileListId, isPickableAgent, type MentionAgent } from "./composer/MentionMenu";
import { useMentionMenu, type MentionSource } from "./composer/useMentionMenu";
import { delegationMentionOf } from "../lib/delegation";
import { AttachmentChips } from "./composer/AttachmentChips";
import { ContextMeter } from "./composer/ContextMeter";
import { isRiskyMode, type ComposerControl, type ComposerControls } from "../lib/composer-controls";
import type { ComposerSuggestion } from "../lib/prompt-suggestion";
import { matchingCommands, pendingHint, slashQuery } from "../lib/slash-commands";
import { SlashCommandMenu, commandListId, promptOptionId } from "./composer/SlashCommandMenu";
import { useDismiss } from "../hooks/useDismiss";
import { useLatest } from "../hooks/useLatest";
import { usePasteImages } from "../hooks/usePasteImages";
import type { ContextUsage, SlashCommand } from "../types";

const MAX_PROMPT_HEIGHT_PX = 180;
/** What an empty composer says when the parent gives no placeholder: a running session or a popout. */
const replyPlaceholder = (agentName: string | undefined) => `Reply to ${agentName ?? "the agent"}`;

/**
 * How long the chips may load before the composer says so in words. A healthy agent answers within
 * seconds; one that is slow to start, or hangs, can take minutes, and three pulsing boxes explain nothing.
 */
export const SLOW_LOAD_MS = 8_000;

/** The skeletons' widths while a draft's chips load: about a model's, a mode's and an effort's. */
const SKELETON_CHIP_WIDTHS = ["w-18", "w-24", "w-14"] as const;

/** Keys that only move the caret; the menu's own keys (Escape, Enter, up and down) are not among them. */
const CARET_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

/** An agent's extra option is open under its config id: `option:fast`. */
type OpenDropdown =
  | "folder"
  | "branch"
  | "agent"
  | "permission"
  | "model"
  | "effort"
  | "more"
  | `option:${string}`
  // A compare draft's model chip, by agent.
  | `model:${string}`
  | null;

/** The one choice a compare chip shows before its agent's models are known. */
const DEFAULT_MODEL_OPTIONS = [{ value: undefined, label: "Default" }];

/** One of the agent's controls: a chip in the row, or a group in the ⋯ menu when it does not fit. */
interface ControlEntry {
  id: "model" | "permission" | "effort" | `option:${string}`;
  label: string;
  control: ComposerControl;
  /** After the value on the chip: a risky mode's shield. */
  trailing?: ReactNode;
  description?: string;
  showLabel?: boolean;
  /** A visible heading over the open menu: the mode menu reads "Mode". */
  heading?: string;
}

/** "3 commands", or nothing for none. */
const countWords = (count: number, one: string): string[] => (count === 0 ? [] : [`${count} ${one}${count === 1 ? "" : "s"}`]);

/** A folder's own name, the last part of its path: "/w/agent-desktop/" gives "agent-desktop". */
function folderNameOf(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

/**
 * Grows the prompt to its text. It is measured at `height: auto`, and in a column that scrolls (a draft in a short
 * window) that brief shrink lets the browser clamp the column's scroll position; setting the height back does not
 * undo it, so each edit would carry Send out of view. The scrolled ancestors' offsets are put back.
 */
function fitToText(field: HTMLTextAreaElement) {
  const scrolled: [HTMLElement, number][] = [];
  for (let node = field.parentElement; node; node = node.parentElement) {
    if (node.scrollTop > 0) scrolled.push([node, node.scrollTop]);
  }
  field.style.height = "auto";
  field.style.height = `${Math.min(field.scrollHeight, MAX_PROMPT_HEIGHT_PX)}px`;
  for (const [node, top] of scrolled) node.scrollTop = top;
}

/** What other parts of the window can do to the composer. */
export interface ComposerHandle {
  /** Adds paths to the prompt (quoted when needed) and focuses it. */
  insertPaths: (paths: readonly string[]) => void;
  /** Adds text after what is there, past a blank line, grows the box to fit, and focuses it. */
  insertText: (text: string) => void;
  /** Puts a message in the prompt in place of what is there (a rewound message, to edit and send again). */
  restore: (text: string, attachments?: readonly string[]) => void;
  /**
   * Returns a message that did not reach the agent, so it need not be typed again. Anything typed or
   * attached meanwhile stays, after the returned message.
   */
  giveBack: (text: string, attachments?: readonly string[]) => void;
  /**
   * True while the prompt and attachments are exactly what the last `restore` or `giveBack` left: nothing typed,
   * sent or cleared since. With `message`, only when that is this message: one composer serves every session.
   */
  holdsRestored: (message?: { text: string; attachments?: readonly string[] }) => boolean;
  /** Empties the prompt and its attachments. */
  clear: () => void;
  /** Puts the cursor in the prompt. */
  focus: () => void;
}

export interface ComposerDockProps {
  /** Dropdowns to show; each is omitted when the agent offers no real choice. */
  controls?: ComposerControls;
  /** True while the agent is working on a turn. */
  isThinking?: boolean;
  /** Interrupts the agent's current turn; shown in place of Send while it works. */
  onStop?: () => void;
  /**
   * While the agent works, Send stays beside Stop and hands the message to `onSendMessage` to queue (the
   * parent holds it until the turn ends). Off: Stop alone, as in a popout or while review comments are held.
   */
  queueing?: boolean;
  placeholder?: string;
  /**
   * The message the agent expects next. The empty prompt shows it in the placeholder's place, where it is
   * not input; Tab or its button makes it text, and Escape dismisses it by its key.
   */
  suggestion?: ComposerSuggestion;
  disabled?: boolean;
  /** True when only sending must wait (e.g. for the agent's install): the prompt can still be written. */
  sendDisabled?: boolean;
  /** `attachments` are file paths, given only when `attachAsFiles` is set. */
  onSendMessage: (message: string, attachments?: string[]) => void;
  /** Words the Send button ("Start 2 sessions") in place of its icon; it sends and is blocked the same way. */
  sendLabel?: string;
  /** Opens a file picker and resolves with the chosen paths; hidden when absent. */
  onAttach?: () => Promise<string[]>;
  handleRef?: Ref<ComposerHandle>;
  /** The agent's slash commands; typing `/` lists them. */
  commands?: SlashCommand[];
  /** The agent's name, for the header of its `/` commands. */
  agentName?: string;
  /**
   * True when the agent takes files with the message (ACP): attached files
   * show as chips and are sent apart from the text. Otherwise their paths
   * are typed into the prompt.
   */
  attachAsFiles?: boolean;
  /** How much of the agent's context window is used; the meter shows once the agent reports it. */
  contextUsage?: ContextUsage;
  /** Opens the inspector's Context tab from the meter; a popout passes none and gets the popover. */
  onOpenContext?: () => void;
  /**
   * A short line under the prompt, e.g. why Send is blocked; a slash command's hint wins, except while
   * `sendDisabled`: then the note says why and the Send button points to it.
   */
  note?: string;
  /** The note sits in the control row, after attach, as the canvas draws a compare run's note; else under the prompt. */
  noteInRow?: boolean;
  /** A draft is asking its agent what it offers: its chips show as skeletons in the row until they arrive. */
  isLoadingControls?: boolean;
  /**
   * A draft's slot between its chips and its card, for the panels that hold it back, so they read in order under
   * the chips. The parent portals each panel into its own place: install above sign-in, whichever showed first
   * (two portals into one node would keep the order they mounted in). The slot takes no room while both are empty.
   */
  aboveCardSlots?: { install: Ref<HTMLDivElement>; signIn: Ref<HTMLDivElement> };
  /** Before a new session starts: the folder it starts in, drawn with its branch in the card's bottom row. */
  folder?: FolderControl;
  /**
   * Before a new session starts: its agents as a row of chips at the top of the card, ticked for a compare run where
   * the folder is a repository. A picked agent's chip carries its model picker.
   */
  agents?: Omit<AgentChipRowProps, "isOpen" | "onToggle" | "onClose" | "modelOf">;
  /** A sentence under a draft's card: how a compare run starts, until one is picked. */
  helper?: string;
  /** A running session's agent, named first in the row; drafts show theirs as chips. */
  sessionAgent?: { profileId: string; name: string };
  /** A running session's agent as a menu of the agents its conversation can continue with; replaces `sessionAgent`'s label. */
  agentPicker?: Omit<SessionAgentPickerProps, "isOpen" | "onToggle" | "onClose">;
  /** Above the card while another agent is picked: what Send will do, and the way back to the session's own agent. */
  switchNote?: { text: string; keepLabel: string; onKeep: () => void };
  /** The icon Send button's accessible name, when it does something other than send to this session's agent. */
  sendName?: string;
  /** In a compare draft: one model picker per ticked agent, joined to its chip. */
  compareModels?: CompareModelControl[];
  /** A compare chip whose agent's models are unknown was opened (or its Try again pressed): ask that agent. */
  onOpenCompareModel?: (profileId: string) => void;
  /** The workspace whose files `@` lists; mentions are off when absent. */
  mentions?: MentionSource;
  /**
   * The agents an `@` at the very start of the message can delegate to; absent turns the group off
   * (drafts, delegated sessions, popouts and compare runs).
   */
  delegationAgents?: readonly MentionAgent[];
  /** The delegation the text asks for, after every change; null when it asks for none. Send clears it. */
  onDelegationMentionChange?: (mention: { agentId: string; task: string } | null) => void;
  /** What the named agent starts on, in the note's place, with Change; a blocking note wins while one is set. */
  delegationSummary?: { text: string; onChange: (attachments?: readonly string[]) => void };
  /**
   * The prompt's text, after every change and once on mount: `clear`, `restore` and Send too, since the
   * parent does not redraw on typing. A mount reports empty, because a composer that went away took its text along.
   */
  onTextChange?: (text: string) => void;
  /** Every time `restore` runs, even with the text already there. */
  onRestored?: (text: string) => void;
  /** Every time `giveBack` runs, with the message returned, not the text it joined. */
  onGivenBack?: (returnedText: string) => void;
  /**
   * A short plain notice for the user, e.g. why a pasted image was not attached. Without it the composer
   * cannot report a failed paste, so it leaves pasting to the browser (a popout has no notice path).
   */
  onNotice?: (message: string) => void;
  /** Names what the composer is for now (the session on screen); a pasted image saved after it changed is dropped. */
  pasteScope?: string;
  /** The composer is mounted but out of sight (a compare run's panel, a removed agent's panel): it takes no paste. */
  isHidden?: boolean;
}

export function ComposerDock({
  controls = {},
  isThinking = false,
  onStop,
  queueing = false,
  placeholder,
  suggestion,
  disabled = false,
  sendDisabled = false,
  sendLabel,
  onSendMessage,
  onAttach,
  handleRef,
  commands = [],
  agentName,
  attachAsFiles = false,
  contextUsage,
  onOpenContext,
  note,
  noteInRow = false,
  isLoadingControls = false,
  aboveCardSlots,
  helper,
  folder,
  agents,
  sessionAgent,
  agentPicker,
  switchNote,
  sendName,
  compareModels,
  onOpenCompareModel,
  mentions,
  delegationAgents,
  onDelegationMentionChange,
  delegationSummary,
  onTextChange,
  onRestored,
  onGivenBack,
  onNotice,
  pasteScope = "",
  isHidden = false,
}: ComposerDockProps) {
  const [text, setDrawnText] = useState("");
  const [attachments, setDrawnAttachments] = useState<string[]>([]);
  // What the box holds counting the changes React has yet to draw: Send can hand its message back at once.
  const draftRef = useRef<{ text: string; attachments: string[] }>({ text: "", attachments: [] });
  const setText = (change: SetStateAction<string>) => {
    const next = typeof change === "function" ? change(draftRef.current.text) : change;
    draftRef.current = { ...draftRef.current, text: next };
    setDrawnText(next);
  };
  const setAttachments = (change: SetStateAction<string[]>) => {
    const next = typeof change === "function" ? change(draftRef.current.attachments) : change;
    draftRef.current = { ...draftRef.current, attachments: next };
    setDrawnAttachments(next);
  };
  const [highlighted, setHighlighted] = useState(0);
  const [isMenuDismissed, setIsMenuDismissed] = useState(false);
  // By key, as another session's suggestion may show in between.
  const [dismissedSuggestions, setDismissedSuggestions] = useState<readonly string[]>([]);
  const [openDropdown, setOpenDropdown] = useState<OpenDropdown>(null);
  const containerRef = useRef<HTMLElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // What the last restore left in the composer, until the user sends or clears it.
  const restoredRef = useRef<{ text: string; attachments: readonly string[] } | null>(null);
  // The box can only be measured once the new text is in it.
  const shouldFitRef = useRef(false);
  // Set by a pick: where the caret goes once the new text is in the box.
  const pendingCaretRef = useRef<number | null>(null);
  // The delegation the last report gave, so an unchanged parse is not reported again.
  const lastDelegationKeyRef = useRef("");
  const onTextChangeRef = useLatest(onTextChange);
  const onDelegationMentionChangeRef = useLatest(onDelegationMentionChange);

  // The draft's chips are drawn beside the heading, outside this footer: a click in them is not outside.
  useDismiss(containerRef, openDropdown !== null, () => setOpenDropdown(null));

  useLayoutEffect(() => {
    if (!shouldFitRef.current || !textareaRef.current) return;
    shouldFitRef.current = false;
    fitToText(textareaRef.current);
  }, [text]);

  useLayoutEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null || !textareaRef.current) return;
    pendingCaretRef.current = null;
    textareaRef.current.setSelectionRange(caret, caret);
    textareaRef.current.focus();
  }, [text]);

  useEffect(() => {
    onTextChangeRef.current?.(text);
  }, [text, onTextChangeRef]);

  /** Closes `name`'s menu if it is the one open; Escape or a click outside another menu leaves that one be. */
  const closeDropdown = (name: string) => setOpenDropdown((current) => (current === name ? null : current));
  const toggle = (name: Exclude<OpenDropdown, null>) =>
    setOpenDropdown((current) => (current === name ? null : name));
  const dropdownProps = (name: Exclude<OpenDropdown, null>, control: ComposerControl) => ({
    options: control.options,
    selected: control.selected,
    isOpen: openDropdown === name,
    onToggle: () => toggle(name),
    // A close, not a toggle: this composer's own dismiss runs on the same click or Escape.
    onClose: () => closeDropdown(name),
    onSelect: (value: string | undefined) => {
      control.onChange(value);
      setOpenDropdown(null);
    },
  });

  // While the agent works, Stop takes Send's place, unless the parent queues what is sent meanwhile.
  const isQueueing = isThinking && Boolean(onStop) && queueing;
  const canSend = !disabled && !sendDisabled && (isQueueing || !(isThinking && onStop));

  // Counts the messages this composer has let go of (Send, clear, restore), so a pasted image still being
  // saved is not added to the next one.
  const messageEpochRef = useRef(0);

  const handleSend = () => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || !canSend) return;
    messageEpochRef.current += 1;
    restoredRef.current = null;
    shouldFitRef.current = true;
    setText("");
    setAttachments([]);
    setOpenDropdown(null);
    mentionMenu.close();
    // Last: a message that cannot go is given back during this call, and nothing may clear it after that.
    if (attachAsFiles) onSendMessage(trimmed, attachments);
    else onSendMessage(trimmed);
  };

  const mentionMenu = useMentionMenu(mentions, delegationAgents);
  // The parent builds the list anew on every render: the parse follows its names, not its identity.
  const delegationAgentsRef = useLatest(delegationAgents);
  const delegationAgentsKey = delegationAgents?.map((agent) => `${agent.id}\u0001${agent.name}`).join("\u0000");
  // Reports the delegation as the text changes; an unchanged parse stays unreported.
  useEffect(() => {
    const agents = delegationAgentsRef.current;
    const mention = agents ? delegationMentionOf(text, agents) : null;
    const key = mention ? `${mention.agentId}\u0000${mention.task}` : "";
    if (key === lastDelegationKeyRef.current) return;
    lastDelegationKeyRef.current = key;
    onDelegationMentionChangeRef.current?.(mention);
  }, [text, delegationAgentsKey, delegationAgentsRef, onDelegationMentionChangeRef]);
  /** The @-mention list follows the caret: moving it off the @word closes the list. */
  const followCaret = (field: HTMLTextAreaElement) =>
    mentionMenu.update(field.value, field.selectionStart ?? field.value.length);
  const query = slashQuery(text);
  const menuCommands = query === null || isMenuDismissed ? [] : matchingCommands(commands, query);

  /** Replaces the @word with the file: a chip for an agent that takes files, its path otherwise. */
  const pickFile = (relativePath: string) => {
    const { mention } = mentionMenu;
    if (!mention || !mentions) return;
    const path = joinWorkspacePath(mentions.root, relativePath);
    const before = text.slice(0, mention.start);
    const after = text.slice(mention.end);
    if (attachAsFiles) {
      setText(before + after.replace(/^ /, ""));
      setAttachments((current) => withAttachments(current, [path]));
    } else {
      setText(`${before}${formatAttachmentPath(path)} ${after.replace(/^ /, "")}`);
    }
    mentionMenu.close();
    textareaRef.current?.focus();
  };

  /** Replaces the @word with `@Agent name ` and puts the caret after the space. */
  const pickAgent = (agent: MentionAgent) => {
    const { mention } = mentionMenu;
    if (!mention) return;
    const before = text.slice(0, mention.start);
    const after = text.slice(mention.end).replace(/^ /, "");
    const next = `${before}@${agent.name} ${after}`;
    const caret = before.length + agent.name.length + 2;
    pendingCaretRef.current = caret;
    setText(next);
    mentionMenu.close();
    if (next === text) {
      // React keeps the text, so the change effect does not run: put the caret where the pick asked now.
      pendingCaretRef.current = null;
      textareaRef.current?.setSelectionRange(caret, caret);
    }
    textareaRef.current?.focus();
  };

  // One keyboard list: the pickable agents first, then the files; the command list only when no @word is open.
  const pickableMentionAgents = mentionMenu.agents.filter(isPickableAgent);
  const mentionRows = { files: mentionMenu.files, query: mentionMenu.mention?.query };
  const [shownRows, setShownRows] = useState(mentionRows);
  if (shownRows.files !== mentionRows.files) {
    setShownRows(mentionRows);
    // A new reading of the folder can move the rows of an unchanged query: the highlight stays on its file.
    const file = shownRows.query === mentionRows.query ? shownRows.files[highlighted - pickableMentionAgents.length] : undefined;
    if (file !== undefined) {
      const row = mentionRows.files.indexOf(file);
      setHighlighted(row === -1 ? 0 : pickableMentionAgents.length + row);
    }
  }
  const pickMention = (index: number) => {
    const agent = pickableMentionAgents[index];
    if (agent !== undefined) {
      pickAgent(agent);
      return;
    }
    const path = mentionMenu.files[index - pickableMentionAgents.length];
    if (path !== undefined) pickFile(path);
  };
  const mentionCount = pickableMentionAgents.length + mentionMenu.files.length;
  // A visible list of only unpickable agents still takes the keys: Return must not send past it.
  const hasMentionList = mentionMenu.agents.length > 0 || mentionMenu.files.length > 0;
  const openMenu =
    hasMentionList
      ? { count: mentionCount, pick: pickMention, dismiss: mentionMenu.close }
      : menuCommands.length > 0
        ? { count: menuCommands.length, pick: (i: number) => pickCommand(menuCommands[i]), dismiss: () => setIsMenuDismissed(true) }
        : null;
  // The row Return takes: a list that got shorter under the highlight has its last row.
  const activeIndex = openMenu ? Math.max(0, Math.min(highlighted, openMenu.count - 1)) : 0;
  const listId = useId();
  const listIds = hasMentionList
    ? [...(mentionMenu.agents.length > 0 ? [agentListId(listId)] : []), ...(mentionMenu.files.length > 0 ? [fileListId(listId)] : [])]
    : [commandListId(listId)];
  const listSize = hasMentionList
    ? [...countWords(mentionMenu.agents.length, "agent"), ...countWords(mentionMenu.files.length, "file")].join(", ")
    : countWords(menuCommands.length, "command").join("");
  const hint = pendingHint(commands, text);
  // The reason a blocked Send gives outranks a slash command's hint.
  const shownNote = sendDisabled && note ? note : (hint ?? note);
  const noteId = useId();
  // A blocked Send points at the note that says why.
  const sendBlockedNoteId = sendDisabled && note ? noteId : undefined;
  const isSendEmpty = !text.trim() && attachments.length === 0;

  const shownSuggestion =
    suggestion &&
    !disabled &&
    !sendDisabled &&
    text === "" &&
    attachments.length === 0 &&
    !dismissedSuggestions.includes(suggestion.key)
      ? suggestion
      : undefined;
  const suggestionId = useId();
  // A narrow composer needs a third line for a long one: it is read whole before it is accepted.
  const shownSuggestionText = shownSuggestion?.text;
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!field) return;
    fitToText(field);
    if (shownSuggestionText === undefined) return;
    // The inspector or the window can narrow the prompt, and behind Settings it measures nothing until it is back.
    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      fitToText(field);
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [shownSuggestionText]);
  const acceptSuggestion = (accepted: ComposerSuggestion) => {
    pendingCaretRef.current = accepted.text.length;
    shouldFitRef.current = true;
    setText(accepted.text);
    // A suggested command is complete: Return sends it, where an open list would take the key.
    setIsMenuDismissed(true);
    mentionMenu.close();
  };
  /** Tab and Escape answer the suggestion while it shows; with a modifier they stay the browser's. */
  const handleSuggestionKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!shownSuggestion || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false;
    if (e.key === "Tab") acceptSuggestion(shownSuggestion);
    else if (e.key === "Escape") setDismissedSuggestions((current) => [...current, shownSuggestion.key]);
    else return false;
    e.preventDefault();
    return true;
  };

  const pickCommand = (command: SlashCommand) => {
    setText(`/${command.name} `);
    mentionMenu.close();
    textareaRef.current?.focus();
  };

  /** Arrow keys, Enter/Tab and Escape drive the open menu (agents and files, or commands). */
  const handleMenuKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!openMenu) return false;
    const last = openMenu.count - 1;
    if (e.key === "ArrowDown") setHighlighted((i) => (last < 0 || i >= last ? 0 : i + 1));
    else if (e.key === "ArrowUp") setHighlighted((i) => (last < 0 || i <= 0 ? Math.max(last, 0) : i - 1));
    else if (e.key === "Enter" || e.key === "Tab") {
      // Nothing can be picked: the list stays open and Return does not send the message past it.
      if (last < 0) {
        e.preventDefault();
        return true;
      }
      openMenu.pick(activeIndex);
    } else if (e.key === "Escape") openMenu.dismiss();
    else return false;
    e.preventDefault();
    return true;
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (handleMenuKey(e) || handleSuggestionKey(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    setHighlighted(0);
    setIsMenuDismissed(false);
    mentionMenu.update(e.target.value, e.target.selectionStart ?? e.target.value.length);
    fitToText(e.target);
  };

  const insertPaths = (paths: readonly string[]) => {
    if (attachAsFiles) setAttachments((current) => withAttachments(current, paths));
    else setText((current) => appendAttachments(current, paths));
    textareaRef.current?.focus();
  };

  // An image in the clipboard is attached as the paperclip's files are; text pastes as the browser does it.
  const handlePaste = usePasteImages({
    scopeOf: () => (disabled || isHidden || !onNotice ? null : `${pasteScope}#${messageEpochRef.current}`),
    onPaths: insertPaths,
    onNotice: (message) => onNotice?.(message),
  });

  useImperativeHandle(handleRef, () => ({
    insertPaths,
    insertText: (inserted) => {
      shouldFitRef.current = true;
      setText((current) => (current.trim() ? `${current.trimEnd()}\n\n${inserted}` : inserted));
      mentionMenu.close();
      textareaRef.current?.focus();
    },
    restore: (restoredText, restoredAttachments = []) => {
      messageEpochRef.current += 1;
      shouldFitRef.current = true;
      setText(restoredText);
      mentionMenu.close();
      if (attachAsFiles) setAttachments([...restoredAttachments]);
      restoredRef.current = { text: restoredText, attachments: attachAsFiles ? [...restoredAttachments] : attachments };
      textareaRef.current?.focus();
      onRestored?.(restoredText);
    },
    giveBack: (returnedText, returnedAttachments = []) => {
      const draft = draftRef.current;
      // What the user typed since stays, after the returned message: a failed send never wipes a new draft.
      const isTyped = draft.text.trim() !== "" && draft.text !== returnedText;
      // A message of files only has no text to put the draft after.
      const nextText = !isTyped ? returnedText : returnedText === "" ? draft.text : `${returnedText}\n\n${draft.text}`;
      const nextAttachments = attachAsFiles ? withAttachments(returnedAttachments, draft.attachments) : draft.attachments;
      shouldFitRef.current = true;
      setText(nextText);
      mentionMenu.close();
      if (attachAsFiles) setAttachments(nextAttachments);
      restoredRef.current = { text: nextText, attachments: nextAttachments };
      textareaRef.current?.focus();
      onGivenBack?.(returnedText);
    },
    holdsRestored: (message) => {
      const restored = restoredRef.current;
      const holds = (expected: readonly string[]) =>
        expected.length === attachments.length && expected.every((path, index) => path === attachments[index]);
      return (
        restored !== null &&
        restored.text === text &&
        holds(restored.attachments) &&
        (message === undefined || (message.text === text && holds(message.attachments ?? [])))
      );
    },
    clear: () => {
      messageEpochRef.current += 1;
      restoredRef.current = null;
      setText("");
      setAttachments([]);
      mentionMenu.close();
    },
    focus: () => textareaRef.current?.focus(),
  }));

  const handleAttach = async () => {
    if (!onAttach) return;
    insertPaths(await onAttach());
  };

  const { permission, model, effort, extras = [] } = controls;
  const selectedPermission = permission?.options.find((o) => o.value === permission.selected);
  const isRiskyPermission = selectedPermission?.risky ?? isRiskyMode(permission?.selected);
  // The agent's controls in the row's order; those past the first few go into the ⋯ menu.
  // The canvas draws the chips without leading icons; only a risky mode keeps a mark, after its name.
  const agentControls: ControlEntry[] = [
    ...(model ? [{ id: "model", label: "Model", control: model } as const] : []),
    ...(permission
      ? [
          {
            id: "permission",
            label: "Permission mode",
            heading: "Mode",
            control: permission,
            trailing: isRiskyPermission ? (
              <ShieldAlert size={12} aria-hidden="true" className="shrink-0 text-status-attention" data-testid="risky-permission-icon" />
            ) : undefined,
          } as const,
        ]
      : []),
    ...(effort ? [{ id: "effort", label: "Effort", control: effort } as const] : []),
    ...extras.map(
      (extra): ControlEntry => ({
        id: `option:${extra.id}`,
        label: extra.label,
        control: extra,
        description: extra.description,
        showLabel: true,
      }),
    ),
  ];
  // A draft's model rides on its agent's chip; a session's stays in the row.
  const rowControls = agents ? agentControls.filter((entry) => entry.id !== "model") : agentControls;
  const { inline: inlineControls, overflow: overflowControls } = splitControls(rowControls);
  const isShowingSkeletons = Boolean(isLoadingControls) && agentControls.length === 0;
  const isSlowLoad = useAfter(isShowingSkeletons, SLOW_LOAD_MS);
  // A draft's composer sits near the top of its column with room below; a session's sits at the window's bottom.
  const isDraft = Boolean(folder || agents);
  const menuSide = isDraft ? "bottom" : "top";

  /** A compare agent's model picker; while its models are unknown, opening it asks the agent. */
  const compareModelPicker = (entry: CompareModelControl) => {
    const key = `model:${entry.profileId}` as const;
    const shared = { label: `${entry.name} model`, align: "left" as const, side: "bottom" as const, chipClassName: JOINED_MODEL_CHIP };
    if (entry.state === "known" && entry.control) {
      return <OptionDropdown key={key} {...shared} {...dropdownProps(key, entry.control)} />;
    }
    const ask = () => onOpenCompareModel?.(entry.profileId);
    return (
      <OptionDropdown
        key={key}
        {...shared}
        options={DEFAULT_MODEL_OPTIONS}
        selected={undefined}
        isOpen={openDropdown === key}
        onToggle={() => toggle(key)}
        onClose={() => closeDropdown(key)}
        onSelect={() => setOpenDropdown(null)}
        onOpen={ask}
        // Not yet asked: the plain "Default" row, until the ask this opening starts shows its skeleton.
        status={entry.state === "unknown" ? undefined : <CompareModelStatus name={entry.name} state={entry.state} onRetry={ask} />}
      />
    );
  };

  /** The model picker joined to a picked agent's chip: a compare agent's, or the draft agent's own. */
  const modelOf = (agentId: string): ReactNode => {
    if (compareModels) {
      const entry = compareModels.find((candidate) => candidate.profileId === agentId);
      return entry ? compareModelPicker(entry) : undefined;
    }
    if (!model) return undefined;
    return (
      <OptionDropdown label="Model" align="left" side={menuSide} chipClassName={JOINED_MODEL_CHIP} {...dropdownProps("model", model)} />
    );
  };

  return (
    <footer ref={containerRef} className={`w-full ${isDraft ? "max-w-draft" : "max-w-chat"} flex flex-col items-center select-none`}>
      {/* Mounted with the agent picker, before any pick: a live region inserted with its text is often not read out. */}
      {agentPicker && (
        <span role="status" data-switch-status="" className="sr-only">
          {switchNote?.text ?? ""}
        </span>
      )}
      {switchNote && (
        <div className="mb-3 flex w-full items-center gap-2 rounded-panel border border-border bg-surface-2 py-2 pl-3 pr-2 text-ui-sm text-fg-secondary">
          <Repeat size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
          <span className="min-w-0 flex-1">{switchNote.text}</span>
          <Button variant="ghost" tone="secondary" size="sm" onClick={switchNote.onKeep}>
            {switchNote.keepLabel}
          </Button>
        </div>
      )}
      {aboveCardSlots && (
        // Hidden while neither place holds a panel; `empty:` no longer applies, since the two places are always there.
        <div data-above-card="" className="mb-3 flex w-full flex-col gap-3 [&:not(:has(>:not(:empty)))]:hidden">
          <div ref={aboveCardSlots.install} data-slot="install" className="empty:hidden" />
          <div ref={aboveCardSlots.signIn} data-slot="sign-in" className="empty:hidden" />
        </div>
      )}
      <div
        data-composer-card=""
        className="relative flex w-full flex-col gap-2.5 rounded-[14px] border border-border bg-surface-2 p-3 transition-colors focus-within:border-border-strong"
      >
        {agents && (
          <AgentChipRow
            {...agents}
            modelOf={modelOf}
            isOpen={openDropdown === "agent"}
            onToggle={() => toggle("agent")}
            onClose={() => closeDropdown("agent")}
          />
        )}
        {attachments.length > 0 && (
          <AttachmentChips
            paths={attachments}
            onRemove={(path) => setAttachments((current) => current.filter((p) => p !== path))}
          />
        )}
        {mentionMenu.agents.length > 0 || mentionMenu.files.length > 0 ? (
          <MentionMenu
            files={mentionMenu.files}
            agents={mentionMenu.agents}
            highlighted={activeIndex}
            listId={listId}
            onPick={pickFile}
            onPickAgent={pickAgent}
            folderName={folderNameOf(mentions?.root ?? "")}
            query={mentionMenu.mention?.query ?? ""}
            side={menuSide}
          />
        ) : (
          menuCommands.length > 0 && (
            <SlashCommandMenu
              commands={menuCommands}
              highlighted={activeIndex}
              listId={listId}
              onPick={pickCommand}
              agentName={agentName}
              side={menuSide}
            />
          )
        )}
        {/* Focus stays in the prompt while a list is open, so its size is said here. Always mounted, to be read out. */}
        <span aria-live="polite" aria-atomic="true" className="sr-only">
          {listSize}
        </span>
        {/* Said once when it comes, as Tab then does something new, and again with the prompt. Always mounted, to be read out. */}
        <span id={suggestionId} aria-live="polite" aria-atomic="true" className="sr-only">
          {shownSuggestion &&
            `${agentName ?? "The agent"} suggests "${shownSuggestion.text}". Press Tab to use it, or Escape to dismiss it.`}
        </span>
        <div className="flex items-start gap-2">
          <textarea
            ref={textareaRef}
            rows={2}
            value={text}
            onChange={handleTextChange}
            onKeyUp={(e) => {
              if (CARET_KEYS.has(e.key)) followCaret(e.currentTarget);
            }}
            onClick={(e) => followCaret(e.currentTarget)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            disabled={disabled}
            placeholder={shownSuggestion?.text ?? placeholder ?? replyPlaceholder(agentName)}
            aria-label="Prompt"
            aria-describedby={shownSuggestion ? suggestionId : undefined}
            aria-autocomplete={openMenu ? "list" : undefined}
            aria-controls={openMenu ? listIds.join(" ") : undefined}
            aria-activedescendant={openMenu && openMenu.count > 0 ? promptOptionId(listId, activeIndex) : undefined}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            // Two lines tall to start (44px), as the canvas draws it, growing with the text.
            className="min-w-0 flex-1 resize-none bg-transparent px-1 text-body text-fg placeholder-fg-subtle outline-none min-h-11 max-h-[180px]"
          />
          {shownSuggestion && (
            <Button
              size="sm"
              aria-label="Use suggestion (Tab)"
              title="Use suggestion"
              onClick={() => acceptSuggestion(shownSuggestion)}
            >
              Tab
            </Button>
          )}
        </div>

        {shownNote && !noteInRow && (
          <p id={noteId} className="text-caption text-fg-muted">
            {shownNote}
          </p>
        )}

        {!shownNote && !noteInRow && delegationSummary && (
          <p className="text-caption text-fg-muted">
            <span>{delegationSummary.text}</span>{" "}
            <button
              type="button"
              onClick={() => delegationSummary.onChange(attachments)}
              className="rounded-sm text-fg-secondary underline underline-offset-2 focus-ring"
            >
              Change
            </button>
          </p>
        )}

        {/* Wraps instead of overflowing: a draft can show folder, agent, mode, model and effort at once. */}
        <div data-composer-row="" className="flex flex-wrap items-center gap-1 text-ui-sm">
          <div className="flex min-w-0 flex-wrap items-center gap-0.5">
            {onAttach && (
              <IconButton
                label="Add attachment"
                title="Attach files"
                onClick={() => void handleAttach()}
                disabled={disabled}
              >
                <Paperclip size={14} />
              </IconButton>
            )}

            {folder && (
              <>
                <DraftChips
                  className="contents"
                  folder={folder}
                  isOpen={(name) => openDropdown === name}
                  onToggle={toggle}
                  onClose={closeDropdown}
                />
                <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-border" />
              </>
            )}

            {agentPicker && !agents && (
              <SessionAgentPicker
                {...agentPicker}
                isOpen={openDropdown === "agent"}
                onToggle={() => toggle("agent")}
                onClose={() => closeDropdown("agent")}
              />
            )}
            {sessionAgent && !agents && !agentPicker && (
              // A running session's agent, named first: a label, since a session cannot change its agent.
              <span data-agent-chip="" className="inline-flex h-6.5 min-w-0 items-center gap-1.5 pl-0.5 pr-1.5 text-ui-sm text-fg-secondary">
                <AgentTile profileId={sessionAgent.profileId} name="" size={16} />
                <span className="truncate">{sessionAgent.name}</span>
              </span>
            )}

            {/* Always mounted: a live region inserted with its text is often not read out. A probe while the
                chips are already there (a sign-in re-check) loads nothing the user waits for, so it stays empty. */}
            <span role="status" className="sr-only">
              {isShowingSkeletons ? `Loading ${agentName ?? "the agent"}'s models and commands…` : ""}
            </span>
            {/* Where the agent's chips will land, so nothing moves when they arrive. */}
            {isShowingSkeletons &&
              SKELETON_CHIP_WIDTHS.map((width) => (
                <span
                  key={width}
                  data-skeleton-chip=""
                  aria-hidden="true"
                  className={`h-6.5 ${width} rounded-md bg-chip motion-safe:animate-pulse`}
                />
              ))}

            {inlineControls.map((entry) => (
              <OptionDropdown
                key={entry.id}
                label={entry.label}
                align="left"
                trailing={entry.trailing}
                description={entry.description}
                showLabel={entry.showLabel}
                heading={entry.heading}
                side={menuSide}
                {...dropdownProps(entry.id, entry.control)}
              />
            ))}

            {overflowControls.length > 0 && (
              <MoreControls
                side={menuSide}
                controls={overflowControls}
                isOpen={openDropdown === "more"}
                onToggle={() => toggle("more")}
                onClose={() => closeDropdown("more")}
                onPicked={() => setOpenDropdown(null)}
              />
            )}

          </div>

          <div className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
            {contextUsage && <ContextMeter {...contextUsage} onOpen={onOpenContext} />}

            {(() => {
              // One action slot: Stop while a turn runs and the box is empty; Queue once the user types or attaches.
              if (isQueueing && !isSendEmpty) {
                return (
                  <IconButton
                    variant="primary"
                    label="Queue message"
                    title={agentName ? `Sent when ${agentName} finishes.` : "Sent when the turn ends."}
                    aria-describedby={sendBlockedNoteId}
                    onClick={handleSend}
                    disabled={!canSend}
                  >
                    <ListPlus size={14} />
                  </IconButton>
                );
              }
              if (isThinking && onStop) {
                return (
                  <IconButton
                    variant="outline"
                    label="Stop agent"
                    title="Stop the agent's current turn"
                    onClick={onStop}
                  >
                    <Square size={11} />
                  </IconButton>
                );
              }
              if (sendLabel) {
                return (
                  <Button
                    variant="primary"
                    aria-describedby={sendBlockedNoteId}
                    onClick={handleSend}
                    disabled={isSendEmpty || !canSend}
                  >
                    {sendLabel}
                    <ArrowUp size={12} aria-hidden="true" />
                  </Button>
                );
              }
              return (
                <IconButton
                  variant="primary"
                  label={sendName ?? "Send message"}
                  aria-describedby={sendBlockedNoteId}
                  onClick={handleSend}
                  disabled={isSendEmpty || !canSend}
                >
                  <ArrowUp size={14} />
                </IconButton>
              );
            })()}
          </div>
        </div>
      </div>
      {/* A compare run's note sits under the card, as drawn; why Send is blocked is a sentence inside it. */}
      {shownNote && noteInRow ? (
        <p id={noteId} data-note-below="" className="mt-2 w-full px-1 text-caption text-fg-subtle">
          {shownNote}
        </p>
      ) : (
        helper && <p data-draft-helper="" className="mt-2 w-full px-1 text-caption text-fg-subtle">{helper}</p>
      )}
      {/* Said in words once the wait is long. Hidden from a screen reader, which heard it from the status when it began. */}
      {isSlowLoad && (
        <p data-slow-load="" aria-hidden="true" className="mt-2 w-full px-1 text-caption text-fg-subtle">
          {`Still loading ${agentName ?? "the agent"}'s models and commands…`}
        </p>
      )}
    </footer>
  );
}
