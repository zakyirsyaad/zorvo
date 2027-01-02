# A suggested next message in the composer

Date: 2027-01-03. Status: approved in conversation. Scope: small, so this is a short design.

## Goal

The user asked for chat suggestions in the input. Once a turn has ended, the empty prompt shows one
message the user is likely to send next, in grey like a placeholder. **Tab** turns it into ordinary
text to edit and send. Nothing is ever sent without the user pressing Send.

## Approaches

1. **Zorvo writes suggestions from rules.** No model call and works for every agent, but it can only
   offer fixed sentences, which the next-step box already does with its buttons. Rejected.
2. **A new agent tool `suggest_prompt`.** Works for every agent with Zorvo's tools, but it is a second
   call at the end of a turn that `wrap_up` already covers. Rejected.
3. **The agent's own prediction, else a `suggestion` in `wrap_up`.** Picked. Claude Code and Qwen Code
   already predict the next prompt, and the other agents get an optional field on a tool they call.

Zorvo never calls a model itself: it holds no keys and its webview makes no network requests.

## What the user sees

- The suggestion takes the place of "Reply to {Agent}". While it is grey it is not input: Return sends
  nothing and Send stays disabled.
- **Tab** puts the text in the box with the caret at its end. A small **Tab** button at the right of the
  prompt does the same for a mouse. **Escape** dismisses it.
- Tab is taken only while a suggestion shows, so the next Tab moves the focus as usual. Shift+Tab is
  never taken. An open `/` or `@` list keeps first claim on the keys.
- It goes away when the user types or attaches a file, and when a turn starts. It never shows in
  another session.
- It does not show while something waits for the user's answer, Send is blocked, messages are queued,
  another agent is picked to continue with, or the composer is hidden. Nor for a worker, a compare run,
  a new-session draft or a popout.

## Sources, in order

1. ACP's `prompt_suggestions_update` (`{suggestions: [{prompt: ContentBlock[]}]}`, most likely first,
   an empty list withdraws it). Agents may send it only to a client that advertises
   `session.promptSuggestions`, so Zorvo does, on v1 and v2. Claude Code sends it.
2. Qwen Code's `qwen/notify/session/prompt-suggestion`. The backend turns it into the update above, so
   the webview has one path.
3. `wrap_up`'s optional `suggestion`, at most 200 characters.

An agent's own prediction is in memory only and is dropped when a prompt goes out, when the agent
starts work on its own, and when the session stops or exits. One that arrives during a turn answers an
older turn and is dropped. `wrap_up`'s is kept on the reply's `nextStep`.

A suggestion is shown as one line of text, in a box that grows to show all of it. One that is empty, over 200 characters, or holds a hidden
or bidirectional character is not shown, so what the user accepts is what they saw.

The next-step box is unchanged. A suggestion that says the same as one of its buttons is not shown.

Checked against the real agents on 2027-01-03: Qwen Code 0.36.0 suggested after both of two short turns
(4 to 8 seconds later), Claude Code 0.120.1 after the third of four (2 seconds later), and withdrew it
with an empty list when the next prompt went out.

## Cost

Claude Code makes one more model request after most turns, from the user's own quota. Its setting
`promptSuggestionEnabled: false` and Qwen Code's `ui.enableFollowupSuggestions: false` turn it off.
Zorvo adds no setting of its own. A worker and a compare run never show a suggestion, so Zorvo opens
their Claude Code sessions with `_meta.claudeCode.options.promptSuggestions: false` and they cost nothing.

## Accessibility

The prompt is described by a line that reads the suggestion and both keys. The same line is a polite
live region, since Tab does something new from that moment on. The button is named "Use suggestion
(Tab)".
