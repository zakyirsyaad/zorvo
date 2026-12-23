import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tokenizeLines, type Token } from "../lib/code-tokens";

const kinds = (tokens: Token[]) => tokens.map((token) => [token.kind, token.text]);

describe("tokenizeLines", () => {
  it("splits a TypeScript line into a keyword, a string and a comment", () => {
    expect(kinds(tokenizeLines(['const a = "x"; // note'], "ts")[0])).toEqual([
      ["keyword", "const"],
      ["plain", " a = "],
      ["string", '"x"'],
      ["plain", "; "],
      ["comment", "// note"],
    ]);
  });

  it("carries a block comment from one line to the next", () => {
    const [first, second] = tokenizeLines(["/* a", "b */ let c"], "ts");

    expect(kinds(first)).toEqual([["comment", "/* a"]]);
    expect(kinds(second)).toEqual([
      ["comment", "b */"],
      ["plain", " "],
      ["keyword", "let"],
      ["plain", " c"],
    ]);
  });

  it("keeps an escaped quote inside its string", () => {
    expect(kinds(tokenizeLines(['x = "a\\"b";'], "ts")[0])).toContainEqual(["string", '"a\\"b"']);
  });

  it("reads a hash as a comment in Python and shell, not in TypeScript", () => {
    expect(kinds(tokenizeLines(["x = 1 # note"], "python")[0]).at(-1)).toEqual(["comment", "# note"]);
    expect(kinds(tokenizeLines(["echo hi # note"], "sh")[0]).at(-1)).toEqual(["comment", "# note"]);
    expect(tokenizeLines(["this.#count = 1"], "ts")[0].some((token) => token.kind === "comment")).toBe(false);
  });

  it("carries a Python triple-quoted string across lines", () => {
    const [first, second, third] = tokenizeLines(['doc = """start', "middle", 'end""" + x'], "python");

    expect(first.at(-1)).toEqual({ kind: "string", text: '"""start' });
    expect(second).toEqual([{ kind: "string", text: "middle" }]);
    expect(third[0]).toEqual({ kind: "string", text: 'end"""' });
  });

  it("marks numbers, but not digits inside a name", () => {
    const tokens = tokenizeLines(["let x2 = 42;"], "ts")[0];

    expect(tokens).toContainEqual({ kind: "number", text: "42" });
    expect(tokens.some((token) => token.text === "2")).toBe(false);
  });

  it("leaves a file of unknown language plain", () => {
    expect(tokenizeLines(["const x = 1 // no"], "")).toEqual([[{ kind: "plain", text: "const x = 1 // no" }]]);
  });

  it("gives back every line exactly, for a real file", () => {
    const lines = readFileSync(join(__dirname, "../lib/diff-stats.ts"), "utf8").split("\n").slice(0, 50);
    const tokens = tokenizeLines(lines, "ts");

    tokens.forEach((line, index) => expect(line.map((token) => token.text).join("")).toBe(lines[index]));
  });

  describe("on a file with too much to color", () => {
    const colored = (tokens: Token[][]) => tokens.flat().filter((token) => token.kind !== "plain").length;
    const STATEMENT = 'const a = 1; return "b"; ';

    it("leaves a minified line whole, and colors the lines around it", () => {
      const minified = STATEMENT.repeat(40_000);

      const [before, long, after] = tokenizeLines(["const a = 1;", minified, "const b = 2;"], "ts");

      expect(long).toEqual([{ kind: "plain", text: minified }]);
      expect(colored([before])).toBe(2);
      expect(colored([after])).toBe(2);
    });

    it("closes a comment that ends inside a minified line", () => {
      const [, , after] = tokenizeLines(["/* a", `b */ ${STATEMENT.repeat(1_000)}`, "const c = 3;"], "ts");

      expect(after[0]).toEqual({ kind: "keyword", text: "const" });
    });

    it("stops coloring a long file partway, and gives back every line", () => {
      const lines = Array.from({ length: 23_000 }, () => STATEMENT);

      const tokens = tokenizeLines(lines, "ts");

      expect(colored(tokens.slice(0, 1_000))).toBe(4_000);
      expect(colored(tokens)).toBeLessThan(26_000);
      expect(tokens.map((line) => line.map((token) => token.text).join(""))).toEqual(lines);
    });
  });
});
