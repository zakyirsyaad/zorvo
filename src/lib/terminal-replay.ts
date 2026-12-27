/* eslint-disable no-control-regex */
/** Zorvo's own mark for where zsh starts a prompt, with the window's columns: `CSI <columns> z`. */
const PROMPT_MARK = "z";
/** zsh starts a prompt with an end-of-line mark and spaces up to the window's edge, which also tells the window's width. */
const ZSH_PROMPT_START_RE = /[%#](?:\x1b\[[\d;]*m)+( {19,})\r \r/g;
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const DCS_APC_PM_RE = /\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)/g;
const COLOR_RE = /\x1b\[[\d;]*m/g;
const SINGLE_ESC_RE = /\x1b(?:[@-Z\\-_78=>]|[()][A-Za-z0-9])/g;
const CONTROL_RE = /[\x00-\x07\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;
/** One step of the replay: a CSI sequence, one control character, or a run of text. */
const STEP_RE = /\x1b\[([0-?]*)[ -/]*([@-~])|[\x00-\x1f]|[^\x00-\x1f]+/g;
/** What follows the space zsh writes when a typed line reaches the edge: the next row, and its first character twice. */
const ZSH_NEXT_ROW_RE = /\r(?:\x1b\[K)?([^\r\n\x1b])\r\1/uy;
/* eslint-enable no-control-regex */

const TAB_COLUMNS = 8;
/** No window is this wide: a program that moves by 999999 only means "to the edge". */
const MAX_MOVE = 1000;
/** Every character before it takes one column of its own. */
const FIRST_COMBINING = "\u0300";
const WIDE_RE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const JOINS_PREVIOUS_RE = /\p{M}|\u200d/u;

/** Drops what moves nothing (titles, colours, stray controls) and marks where zsh prompts start. */
export function withoutDecoration(raw: string): string {
  return raw
    .replace(ZSH_PROMPT_START_RE, (_match, spaces: string) => `\x1b[${spaces.length + 1}${PROMPT_MARK}`)
    .replace(OSC_RE, "")
    .replace(DCS_APC_PM_RE, "")
    .replace(COLOR_RE, "")
    .replace(SINGLE_ESC_RE, "")
    .replace(CONTROL_RE, "");
}

/** Where the text that tells its window's width begins; the text's length when none does. */
export function firstPromptAt(text: string): number {
  // eslint-disable-next-line no-control-regex
  const at = text.search(/\x1b\[\d+z/);
  return at === -1 ? text.length : at;
}

interface Row {
  /** One entry per column; a wide character's second column is empty. */
  cells: string[];
  /** The columns the window had when the row above ran over its edge into this one, else 0. */
  wrappedAt: number;
}

/**
 * Text as the terminal showed it, for output `withoutDecoration` returned: the cursor moves with
 * which a shell redraws a recalled or edited line are followed, and a line's rows are joined again.
 * Until a prompt tells the window's width no row ends at an edge, and moves between rows are ignored.
 */
export function replayTerminal(text: string): string {
  const rows: Row[] = [{ cells: [], wrappedAt: 0 }];
  let columns = Infinity;
  let row = 0;
  let column = 0;
  /** The cursor never climbs above it: rows before a prompt or a cleared screen are history. */
  let top = 0;

  const cells = () => rows[row].cells;
  const startAfterEverything = () => {
    while (rows.length > 1 && rows[rows.length - 1].cells.length === 0 && rows.length - 1 > row) rows.pop();
    row = rows.length - 1;
    if (cells().some((cell) => cell.trim() !== "")) {
      rows.push({ cells: [], wrappedAt: 0 });
      row += 1;
    }
    rows[row] = { cells: [], wrappedAt: 0 };
    column = 0;
    top = row;
  };
  const wrap = () => {
    row += 1;
    column = 0;
    if (row === rows.length) rows.push({ cells: [], wrappedAt: columns });
    else rows[row].wrappedAt = columns;
  };
  const put = (value: string, width: number) => {
    if (column + width > columns) wrap();
    const line = cells();
    while (line.length < column) line.push(" ");
    line[column] = value;
    for (let filler = 1; filler < width; filler += 1) line[column + filler] = "";
    column += width;
  };
  const type = (run: string) => {
    for (const ch of run) {
      if (ch < FIRST_COMBINING) put(ch, 1);
      else if (JOINS_PREVIOUS_RE.test(ch) && column > 0) {
        const line = cells();
        const at = line[column - 1] === "" && column > 1 ? column - 2 : column - 1;
        line[at] = (line[at] ?? "") + ch;
      } else put(ch, WIDE_RE.test(ch) ? 2 : 1);
    }
  };
  const tab = () => {
    const next = Math.min((Math.floor(column / TAB_COLUMNS) + 1) * TAB_COLUMNS, columns);
    if (column >= cells().length && next > column) put("\t", next - column);
    else column = next;
  };
  const control = (params: string, final: string) => {
    const count = Math.min(Math.max(1, Number.parseInt(params, 10) || 1), MAX_MOVE);
    const line = cells();
    // At the edge the cursor still stands on the last column, until the next character wraps.
    const at = Math.min(column, columns - 1);
    switch (final) {
      case PROMPT_MARK:
        startAfterEverything();
        columns = count;
        break;
      case "A":
        if (columns !== Infinity) row = Math.max(top, row - count);
        break;
      case "B":
        if (columns !== Infinity) row = Math.min(rows.length - 1, row + count);
        break;
      case "C":
        column = Math.min(at + count, columns - 1);
        break;
      case "D":
        column = Math.max(0, at - count);
        break;
      case "G":
        column = Math.min(count, columns) - 1;
        break;
      case "K":
        if (params === "" || params === "0") line.splice(at);
        else line.fill(" ", 0, params === "1" ? at + 1 : line.length);
        break;
      case "J":
        if (params !== "" && params !== "0") startAfterEverything();
        else {
          line.splice(at);
          rows.splice(row + 1);
        }
        break;
      case "H":
      case "f":
        startAfterEverything();
        break;
      case "P":
        line.splice(at, count);
        break;
      case "X":
        line.fill(" ", at, at + count);
        break;
      case "@":
        if (at < line.length) line.splice(at, 0, ...Array<string>(count).fill(" "));
        if (line.length > columns) line.splice(columns);
        break;
    }
  };

  for (const step of text.matchAll(STEP_RE)) {
    const [run, params, final] = step;
    if (final !== undefined) control(params, final);
    else if (run === "\n") {
      row += 1;
      if (row === rows.length) rows.push({ cells: [], wrappedAt: 0 });
      column = 0;
    } else if (run === "\r") column = 0;
    else if (run === "\b") column = Math.max(0, Math.min(column, columns - 1) - 1);
    else if (run === "\t") tab();
    else if (run >= " ") {
      ZSH_NEXT_ROW_RE.lastIndex = step.index + run.length;
      if (columns !== Infinity && run.endsWith(" ") && ZSH_NEXT_ROW_RE.test(text)) {
        type(run.slice(0, -1));
        // The window may have been resized since the prompt: zsh wraps at the edge it has now.
        if (column > 0) columns = column;
        type(" ");
      } else type(run);
    }
  }

  return rows
    .map(({ cells: line, wrappedAt }, index) => {
      // A row cut short after the wrap no longer runs into the next one.
      const isJoined = wrappedAt > 0 && rows[index - 1].cells.length >= wrappedAt - 1;
      const runsOn = index + 1 < rows.length && rows[index + 1].wrappedAt > 0 && line.length >= rows[index + 1].wrappedAt - 1;
      const shown = line.join("");
      return `${index === 0 || isJoined ? "" : "\n"}${runsOn ? shown : shown.replace(/ +$/, "")}`;
    })
    .join("");
}
