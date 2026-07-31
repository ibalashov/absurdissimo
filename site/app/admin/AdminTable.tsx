"use client";

// Shared admin table (VocabCards #717). The sort / drag-to-rearrange /
// hide-columns triad is the standing rule for every admin table, and it had
// been copy-adapted per page (cards, pairs). This is that pattern as one
// component: column definitions in, a table with a persisted column
// selection out. Client-side sorting only — it exists for the small, already
// aggregated tables; server-paged views (cards inventory) keep their own
// sort wiring.

import { useEffect, useMemo, useState, type ReactNode } from "react";

export interface AdminTableColumn<Row> {
  key: string;
  label: string;
  numeric?: boolean;
  // Columns are visible unless a definition opts out.
  defaultVisible?: boolean;
  title?: string;
  // Omit to make the column unsortable. `null` sorts last in both
  // directions: "no data" is not a small number.
  sortValue?: (row: Row) => string | number | null;
  render: (row: Row) => ReactNode;
}

export interface AdminTableSort {
  key: string;
  direction: "asc" | "desc";
}

interface AdminTableProps<Row> {
  columns: AdminTableColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string | number;
  // localStorage key for the column selection; unique per table.
  storageKey: string;
  defaultSort?: AdminTableSort;
  caption?: string;
  // Rendered at the left of the tools row, opposite the column picker.
  tools?: ReactNode;
  empty?: ReactNode;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// Stored as {visible, known}: `visible` is the admin's selection in display
// order, `known` the column set that existed when it was saved — so columns
// added by a later release join the view instead of resetting the selection.
function loadVisible(storageKey: string, columns: AdminTableColumn<unknown>[]): string[] {
  const defaults = columns
    .filter((column) => column.defaultVisible !== false)
    .map((column) => column.key);
  const current = new Set(columns.map((column) => column.key));
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      const { visible, known } = parsed as { visible?: unknown; known?: unknown };
      if (isStringArray(visible) && isStringArray(known)) {
        const savedKnown = new Set(known);
        const kept = visible.filter((key) => current.has(key));
        const fresh = columns
          .filter(
            (column) =>
              column.defaultVisible !== false &&
              !savedKnown.has(column.key) &&
              !kept.includes(column.key),
          )
          .map((column) => column.key);
        if (kept.length + fresh.length > 0) return [...kept, ...fresh];
      }
    }
  } catch {
    // Corrupt or unavailable storage falls back to the shipped defaults.
  }
  return defaults;
}

function saveVisible(storageKey: string, visible: string[], columns: AdminTableColumn<unknown>[]) {
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ visible, known: columns.map((column) => column.key) }),
    );
  } catch {
    // Private mode — the in-memory selection still works.
  }
}

function compare(a: string | number, b: string | number): number {
  return typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b), undefined, {
        numeric: true,
        sensitivity: "base",
      });
}

export default function AdminTable<Row>({
  columns,
  rows,
  rowKey,
  storageKey,
  defaultSort,
  caption,
  tools,
  empty,
}: AdminTableProps<Row>) {
  const [visible, setVisible] = useState<string[]>(() =>
    columns.filter((column) => column.defaultVisible !== false).map((column) => column.key),
  );
  const [sort, setSort] = useState<AdminTableSort | null>(defaultSort ?? null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  // The selection is client-only state; hydrate after mount.
  useEffect(() => {
    setVisible(loadVisible(storageKey, columns as AdminTableColumn<unknown>[]));
    // Column definitions are module constants; the storage key identifies them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const shown = useMemo(
    () =>
      visible
        .map((key) => columns.find((column) => column.key === key))
        .filter((column): column is AdminTableColumn<Row> => column !== undefined),
    [visible, columns],
  );

  const sorted = useMemo(() => {
    const column = sort && columns.find((item) => item.key === sort.key);
    if (!column?.sortValue) return rows;
    const value = column.sortValue;
    return rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        const left = value(a.row);
        const right = value(b.row);
        // Missing values sink to the bottom either way round.
        if (left === null || right === null) {
          if (left === right) return a.index - b.index;
          return left === null ? 1 : -1;
        }
        const result = compare(left, right);
        return (sort!.direction === "asc" ? result : -result) || a.index - b.index;
      })
      .map((entry) => entry.row);
  }, [rows, sort, columns]);

  function toggleSort(column: AdminTableColumn<Row>) {
    if (!column.sortValue) return;
    setSort((current) =>
      current?.key === column.key
        ? { key: column.key, direction: current.direction === "desc" ? "asc" : "desc" }
        : { key: column.key, direction: column.numeric ? "desc" : "asc" },
    );
  }

  function toggleColumn(key: string) {
    setVisible((current) => {
      let next: string[];
      if (current.includes(key)) {
        if (current.length === 1) return current;
        next = current.filter((item) => item !== key);
      } else {
        // Re-enabled columns land back near their canonical position rather
        // than at the end, so the table stays recognisable after rearranging.
        const canonical = columns.map((column) => column.key);
        const at = current.reduce(
          (position, item, index) =>
            canonical.indexOf(item) < canonical.indexOf(key) ? index + 1 : position,
          0,
        );
        next = [...current.slice(0, at), key, ...current.slice(at)];
      }
      saveVisible(storageKey, next, columns as AdminTableColumn<unknown>[]);
      return next;
    });
  }

  function moveColumn(fromKey: string, toKey: string) {
    setVisible((current) => {
      const from = current.indexOf(fromKey);
      const to = current.indexOf(toKey);
      if (from < 0 || to < 0 || from === to) return current;
      const next = [...current];
      next.splice(to, 0, ...next.splice(from, 1));
      saveVisible(storageKey, next, columns as AdminTableColumn<unknown>[]);
      return next;
    });
  }

  return (
    <>
      <div className="admin-table-tools">
        {tools}
        <details className="admin-column-picker">
          <summary>Columns</summary>
          <div className="admin-column-menu">
            {columns.map((column) => (
              <label key={column.key}>
                <input
                  type="checkbox"
                  checked={visible.includes(column.key)}
                  disabled={visible.length === 1 && visible.includes(column.key)}
                  onChange={() => toggleColumn(column.key)}
                />
                {column.label}
              </label>
            ))}
          </div>
        </details>
      </div>

      {rows.length === 0 ? (
        empty ?? <p className="admin-muted">Nothing to show yet.</p>
      ) : (
        <div className="lab-table-scroll">
          <table className="lab-table admin-table">
            {caption && <caption className="admin-table-caption">{caption}</caption>}
            <thead>
              <tr>
                {shown.map((column) => (
                  <th
                    key={column.key}
                    scope="col"
                    title={column.title ?? "Drag to re-arrange"}
                    draggable
                    onDragStart={(event) => {
                      setDragKey(column.key);
                      event.dataTransfer.effectAllowed = "move";
                      // WebKit refuses to start a drag without payload data.
                      event.dataTransfer.setData("text/plain", column.key);
                    }}
                    onDragOver={(event) => {
                      if (dragKey && dragKey !== column.key) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        if (dragOverKey !== column.key) setDragOverKey(column.key);
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (dragKey) moveColumn(dragKey, column.key);
                      setDragKey(null);
                      setDragOverKey(null);
                    }}
                    onDragEnd={() => {
                      setDragKey(null);
                      setDragOverKey(null);
                    }}
                    aria-sort={
                      sort?.key === column.key
                        ? sort.direction === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                    className={[
                      column.numeric ? "num" : "",
                      "admin-th-drag",
                      dragKey === column.key ? "dragging" : "",
                      dragOverKey === column.key && dragKey !== column.key ? "drop-target" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    {column.sortValue ? (
                      <button
                        type="button"
                        className={sort?.key === column.key ? "active" : undefined}
                        onClick={() => toggleSort(column)}
                      >
                        {column.label}
                        {sort?.key === column.key
                          ? sort.direction === "desc"
                            ? " ↓"
                            : " ↑"
                          : ""}
                      </button>
                    ) : (
                      column.label
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={rowKey(row)}>
                  {shown.map((column) => (
                    <td key={column.key} className={column.numeric ? "num" : undefined}>
                      {column.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
