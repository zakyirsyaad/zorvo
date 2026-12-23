import { parseAllDocuments } from "yaml";

/** An integer from 2^53 on has at least 16 digits, so most files need no second look at their numbers. */
const LONG_DIGITS = /\d{16}/;
const INTEGER = /^-?\d+$/;

/**
 * Keeps an integer a number cannot hold as a bigint, from the digits the file has. A WebKit that does not pass
 * them on gives no way to know them, and a changed number must not read as the file's own, so that is an error.
 */
function exactNumber(_key: string, value: unknown, context?: { source?: string }): unknown {
  if (typeof value !== "number" || !Number.isInteger(value) || Number.isSafeInteger(value)) return value;
  if (context?.source === undefined) throw new Error("it holds a number too large to show");
  return INTEGER.test(context.source) ? BigInt(context.source) : value;
}

function parseYaml(text: string): unknown[] {
  const documents = parseAllDocuments(text, { intAsBigInt: true });
  return documents.length === 0
    ? [null]
    : documents.map((document) => {
        // The rest of the message is a drawing of the line, which only makes sense in a terminal.
        if (document.errors.length > 0) throw new Error(document.errors[0].message.split("\n")[0].replace(/:$/, ""));
        return document.toJS() as unknown;
      });
}

/** The values of a JSON or YAML text, one per document (a JSON text is one); throws when it cannot be read. */
export function parseStructured(kind: "json" | "yaml", text: string): unknown[] {
  if (kind === "yaml") return parseYaml(text);
  return [LONG_DIGITS.test(text) ? JSON.parse(text, exactNumber) : JSON.parse(text)];
}
