import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { DelimitedTable, ROW_LIMIT } from "../components/files/DelimitedTable";

const rowTexts = () => screen.getAllByRole("row").map((row) => [...row.children].map((cell) => cell.textContent?.trim()));

describe("DelimitedTable", () => {
  it("shows every cell of a file whose first line is a title, not the header", () => {
    render(<DelimitedTable rows={[["Report 2026"], ["name", "total"], ["Ana", "12"]]} />);

    expect(rowTexts()).toEqual([["Report 2026", ""], ["name", "total"], ["Ana", "12"]]);
  });

  it("leaves the missing cells of a short row blank", () => {
    render(<DelimitedTable rows={[["name", "total"], ["Ana"]]} />);

    expect(rowTexts()).toEqual([["name", "total"], ["Ana", ""]]);
  });

  it("takes its columns from the rows it draws, not from one past the limit", () => {
    const rows = [["n"], ...Array.from({ length: ROW_LIMIT }, (_, i) => [String(i)]), ["a", "b", "c"]];
    render(<DelimitedTable rows={rows} />);

    expect(screen.getAllByRole("columnheader")).toHaveLength(1);
  });
});
