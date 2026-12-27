import { afterEach, describe, expect, it, vi } from "vitest";
import { parseStructured } from "../lib/structured-text";

describe("parseStructured", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads ordinary JSON as it is", () => {
    expect(parseStructured("json", '{"a":[1,2.5,-3,1e21],"b":null}')).toEqual([{ a: [1, 2.5, -3, 1e21], b: null }]);
  });

  it("keeps an integer a number cannot hold, and leaves the digits inside a string alone", () => {
    expect(parseStructured("json", '{"id":-1234567890123456789,"hash":"1234567890123456789","big":1e21}')).toEqual([
      { id: -1234567890123456789n, hash: "1234567890123456789", big: 1e21 },
    ]);
  });

  it("refuses rather than change a number, where WebKit does not say how the file writes it", () => {
    const parse = JSON.parse;
    vi.spyOn(JSON, "parse").mockImplementation((text: string, reviver?: (key: string, value: unknown) => unknown) =>
      parse(text, reviver && ((key: string, value: unknown) => reviver(key, value))),
    );

    expect(() => parseStructured("json", '{"id":1234567890123456789}')).toThrow("it holds a number too large to show");
    expect(parseStructured("json", '{"id":"1234567890123456789"}')).toEqual([{ id: "1234567890123456789" }]);
  });

  it("gives an empty YAML file one empty document", () => {
    expect(parseStructured("yaml", "")).toEqual([null]);
  });

  it("words a YAML error on one line", () => {
    expect(() => parseStructured("yaml", "a: [1\nb: 2")).toThrow(/^[^\n]+$/);
  });
});
