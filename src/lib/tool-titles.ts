import type { ToolExecution } from '../types';

/**
 * Agents name their tool calls in different ways: a sentence, the tool's bare name, or the name with
 * its whole JSON input. These read the title into the words a row shows, the same for every agent.
 */

/** Where agents put the server and the name of an MCP tool. */
const MCP_TITLES: readonly RegExp[] = [
  // Codex: "mcp.zorvo.browser". Antigravity: "Run mcp_zorvo_browser".
  /^mcp\.(?<server>[^.\s]+)\.(?<tool>\S+)$/,
  /^(?:Run )?mcp_(?<server>[^_\s]+)_(?<tool>\S+)$/,
  // Qwen Code: 'browser (zorvo MCP Server): {"operation":"click"}'.
  /^(?<tool>\S+) \((?<server>[^)]+) MCP Server\)/,
  // Antigravity names Zorvo's own tools without the prefix.
  /^(?<server>zorvo)_(?<tool>\w+)$/,
];
const MCP_PROVIDER_NAME = /^mcp__(?<server>.+?)__(?<tool>.+)$/;
/** Codex reports an MCP call as an `execute` with no command, titled "zorvo: browser". */
const SERVER_AND_TOOL = /^(?<server>[\w-]+): (?<tool>[\w./-]+)$/;

/** Enough for any tool's name. The text is the agent's, and may be as long as it likes. */
const MAX_NAME_LENGTH = 300;

/** "zorvo: browser" for a call of an MCP server's tool, whichever way its agent wrote it. */
export function mcpToolOf(tool: ToolExecution): string | undefined {
  const isUnnamedCommand = tool.kind === 'execute' && !tool.command;
  const title = tool.name.slice(0, MAX_NAME_LENGTH);
  const match =
    MCP_PROVIDER_NAME.exec((tool.providerToolName ?? '').slice(0, MAX_NAME_LENGTH)) ??
    MCP_TITLES.map((pattern) => pattern.exec(title)).find(Boolean) ??
    (isUnnamedCommand ? SERVER_AND_TOOL.exec(title) : null);
  return match?.groups ? `${match.groups.server}: ${match.groups.tool}` : undefined;
}

const SKILL_TITLES: readonly RegExp[] = [/^Load skill: (.+)$/, /^Skill: Use skill: "([^"]+)"/];

/** The skill a call loads: its name when the agent says it, '' when it does not; undefined for any other tool. */
export function skillOf(tool: ToolExecution): string | undefined {
  for (const pattern of SKILL_TITLES) {
    const match = pattern.exec(tool.name);
    if (match) return match[1];
  }
  const isSkill = tool.name.toLowerCase() === 'skill' || tool.providerToolName?.toLowerCase() === 'skill';
  return isSkill ? subjectOf(tool) ?? '' : undefined;
}

const SEARCH_TITLES: readonly RegExp[] = [
  /^(?:grep|glob|web ?search|search(?: for)?):? +(.+)$/is,
  // Antigravity titles a search with the words it looked for.
  /^(".+)$/s,
];

/** What a search looked for, and where when the agent says so. */
export function searchedFor(tool: ToolExecution): string | undefined {
  for (const pattern of SEARCH_TITLES) {
    const match = pattern.exec(tool.name);
    if (match) return match[1];
  }
  return subjectOf(tool);
}

export const isWebSearch = (tool: ToolExecution): boolean => /^web ?search\b/i.test(tool.name) || / on Web$/.test(tool.name);

/** The subject read from the tool's input; a saved transcript may hold anything there. */
export const subjectOf = (tool: ToolExecution): string | undefined =>
  typeof tool.subject === 'string' && tool.subject ? tool.subject : undefined;

/** Names with no words of their own, in lower case and without underscores. */
const PLAIN_NAMES: ReadonlyMap<string, string> = new Map([
  ['glob', 'Looked for files'],
  ['grep', 'Searched the code'],
  ['websearch', 'Searched the web'],
  ['webfetch', 'Fetched a page'],
  ['skill', 'Loaded a skill'],
  ['subagent', 'Started a subagent'],
  ['question', 'Asked you a question'],
  ['execute', 'Ran a script'],
  ['shell', 'Ran a command'],
  ['runshellcommand', 'Ran a command'],
  ['askuserquestion', 'Asked you a question'],
  ['taskstop', 'Stopped a background task'],
  ['toolsearch', 'Looked up tools'],
]);
/** Said only of a call the agent itself reports as an edit. */
const PLAIN_EDITS: ReadonlyMap<string, string> = new Map([
  ['edit', 'Edited a file'],
  ['write', 'Wrote a file'],
  ['writefile', 'Wrote a file'],
]);
/** Titles of a command the agent did not name: Claude Code's own, and Zorvo's word for no title. */
const UNNAMED_COMMANDS: ReadonlySet<string> = new Set(['terminal', 'tool']);

/** Qwen Code's titles of tools whose input says nothing to you: "ToolSearch: select:agent". */
const NAME_AND_INPUT = /^(ToolSearch|AskUserQuestion|TaskStop): /;

/** "update_steps" for Antigravity's "Run update_steps": a tool's name, not a command. */
export const ranToolOf = (tool: ToolExecution): string | undefined =>
  tool.kind === 'execute' ? undefined : /^Run(?:ning)? ([a-z]+(?:_[a-z]+)+)$/.exec(tool.name)?.[1];

/** The agent's title, or a sentence in its place when it is only a tool's name. */
export function plainTitle(tool: ToolExecution): string {
  // "Tool" is Zorvo's own word for a call the agent never titled.
  const isUntitled = tool.name === 'Tool' && Boolean(tool.providerToolName);
  const name = isUntitled ? tool.providerToolName! : tool.name;
  const key = (NAME_AND_INPUT.exec(name)?.[1] ?? name).toLowerCase().replaceAll('_', '');
  if (tool.kind === 'execute' && UNNAMED_COMMANDS.has(key)) return 'Ran a command';
  const edit = isUntitled || tool.kind === 'edit' ? PLAIN_EDITS.get(key) : undefined;
  return PLAIN_NAMES.get(key) ?? edit ?? name;
}

/**
 * The command a tool ran: from its input, or its title, where Antigravity puts it. Undefined when the
 * title is only the tool's name.
 */
export function commandOfTool(tool: ToolExecution): string | undefined {
  if (tool.kind !== 'execute') return undefined;
  if (tool.command) return tool.command;
  const isTitled = mcpToolOf(tool) === undefined && skillOf(tool) === undefined && plainTitle(tool) === tool.name;
  return isTitled ? tool.name : undefined;
}

/** A line that only prepares the shell for the command under it. */
const SETUP_LINE = /^\s*(?:export [A-Za-z_]\w*=.*|set [-+]\S.*|#.*)?$/;
/** What makes a line run something, or go on in the next one: such a line is never left out. */
const RUNS_OR_GOES_ON = /[`|&;]|\$\(|<\(|\\$/;

/** The command from its first line that does something; all of it when no line does. */
export function commandLead(command: string): string {
  const lines = command.split('\n');
  const start = lines.findIndex((line) => !SETUP_LINE.test(line) || RUNS_OR_GOES_ON.test(line) || hasOpenQuote(line));
  return start > 0 ? lines.slice(start).join('\n') : command;
}

const hasOpenQuote = (line: string): boolean =>
  (line.match(/"/g)?.length ?? 0) % 2 === 1 || (line.match(/'/g)?.length ?? 0) % 2 === 1;

/** A tool's output without the Markdown fence some agents put around all of it. */
export function outputText(text: string): string {
  const lines = text.trim().split('\n');
  const fence = /^`{3,}/.exec(lines[0])?.[0];
  if (fence === undefined || lines.length < 2 || lines[lines.length - 1] !== fence || lines[0].includes('`', fence.length)) return text;
  const inner = lines.slice(1, -1).join('\n');
  return inner.includes(fence) ? text : inner;
}
