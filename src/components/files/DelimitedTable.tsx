import { memo } from "react";

/** The most body rows drawn; a long export still says how many it has. */
export const ROW_LIMIT = 500;

/**
 * CSV/TSV rows as a table: the first row is the header, and a big file stops at ROW_LIMIT. It is as wide as its
 * widest drawn row, since an export may start with a title line above the real header. Memoized like `FileLines`:
 * the window re-renders on every streamed frame.
 */
export const DelimitedTable = memo(function DelimitedTable({ rows }: { rows: readonly string[][] }) {
  if (rows.length === 0) {
    return <p className="px-4 py-3 text-ui-sm text-fg-muted">This file is empty.</p>;
  }
  const [header, ...body] = rows;
  const shown = body.slice(0, ROW_LIMIT);
  const columnCount = shown.reduce((widest, row) => Math.max(widest, row.length), header.length);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="min-w-full border-collapse text-left text-ui-sm">
        <thead className="sticky top-0 z-10 bg-surface-2 text-caption text-fg-subtle">
          <tr>
            {header.map((cell, index) => (
              <th key={index} className="border-b border-border px-3 py-1.5 font-medium whitespace-nowrap">
                {cell || " "}
              </th>
            ))}
            {header.length < columnCount && <td colSpan={columnCount - header.length} className="border-b border-border" />}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="border-b border-border px-3 py-1.5 align-top whitespace-pre-wrap">
                  {cell}
                </td>
              ))}
              {/* One cell for all that a short row lacks: a cell each would let one very wide row draw millions. */}
              {row.length < columnCount && <td colSpan={columnCount - row.length} className="border-b border-border" />}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > ROW_LIMIT && (
        <p className="px-3 py-2 text-caption text-fg-subtle">
          Showing the first {ROW_LIMIT} of {body.length} rows.
        </p>
      )}
    </div>
  );
});
