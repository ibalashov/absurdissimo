"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { languageFlag, languageName } from "@/lib/api";
import {
  fetchPairOverview,
  updatePairStatuses,
  type PairOverviewRow,
} from "@/lib/admin";
import { useAdminPair } from "@/lib/useAdminPair";

type SortKey =
  | "default"
  | "pair"
  | "status"
  | "corpus_words"
  | "associations"
  | "word_info_version"
  | "word_info_count"
  | "keywords"
  | "starter_pack"
  | "dict_shipped"
  | "dict_entries"
  | "usage_7d"
  | "usage_30d";

interface Column {
  key: SortKey;
  label: string;
  numeric?: boolean;
  defaultVisible: boolean;
  render: (row: PairOverviewRow) => ReactNode;
}

const COLUMNS_KEY = "admin.pairs.columns.v1";
const number = (value: number | null | undefined) =>
  value == null ? "—" : value.toLocaleString("en-US");

const COLUMNS: Column[] = [
  {
    key: "pair",
    label: "Pair",
    defaultVisible: true,
    render: (row) => (
      <span
        className="pairs-pair"
        title={`${languageName(row.source_language)} → ${languageName(row.target_language)}`}
      >
        <strong>{row.pair}</strong>
        <span>
          {languageFlag(row.source_language) ?? row.source_language} →{" "}
          {languageFlag(row.target_language) ?? row.target_language}
        </span>
      </span>
    ),
  },
  {
    key: "status",
    label: "Status",
    defaultVisible: true,
    render: () => null,
  },
  {
    key: "corpus_words",
    label: "Corpus words",
    numeric: true,
    defaultVisible: true,
    render: (row) => number(row.corpus.word_count),
  },
  {
    key: "associations",
    label: "Associations",
    numeric: true,
    defaultVisible: true,
    render: (row) => number(row.corpus.association_count),
  },
  {
    key: "word_info_version",
    label: "Word info v",
    defaultVisible: true,
    render: (row) =>
      row.word_info.prompt_versions.length
        ? row.word_info.prompt_versions.join(", ")
        : "—",
  },
  {
    key: "word_info_count",
    label: "Word info",
    numeric: true,
    defaultVisible: true,
    render: (row) => number(row.word_info.entry_count),
  },
  {
    key: "keywords",
    label: "Keywords",
    numeric: true,
    defaultVisible: true,
    render: (row) => number(row.keywords.verified_word_count),
  },
  {
    key: "starter_pack",
    label: "Starter cards",
    numeric: true,
    defaultVisible: true,
    render: (row) => number(row.starter_pack.card_count),
  },
  {
    key: "dict_shipped",
    label: "Dict pack",
    defaultVisible: true,
    render: (row) =>
      row.dict_pack.shipped == null
        ? "—"
        : row.dict_pack.shipped
          ? "Shipped"
          : "Missing",
  },
  {
    key: "dict_entries",
    label: "Dict entries",
    numeric: true,
    defaultVisible: true,
    render: (row) => number(row.dict_pack.entry_count),
  },
  {
    key: "usage_7d",
    label: "Usage 7d",
    numeric: true,
    defaultVisible: true,
    render: (row) => number(row.usage.cards_served_7d),
  },
  {
    key: "usage_30d",
    label: "Usage 30d",
    numeric: true,
    defaultVisible: true,
    render: (row) => number(row.usage.cards_served_30d),
  },
];

const DEFAULT_COLUMNS = COLUMNS.filter((column) => column.defaultVisible).map(
  (column) => column.key,
);

function isSortKey(value: unknown): value is SortKey {
  return COLUMNS.some((column) => column.key === value);
}

function isSortKeyArray(value: unknown): value is SortKey[] {
  return Array.isArray(value) && value.every(isSortKey);
}

function loadVisibleColumns(): SortKey[] {
  try {
    const raw = localStorage.getItem(COLUMNS_KEY);
    if (!raw) return DEFAULT_COLUMNS;
    const parsed: unknown = JSON.parse(raw);
    if (isSortKeyArray(parsed) && parsed.length) return parsed;
    if (typeof parsed === "object" && parsed !== null) {
      const { visible, known } = parsed as {
        visible?: unknown;
        known?: unknown;
      };
      if (isSortKeyArray(visible) && isSortKeyArray(known)) {
        const fresh = COLUMNS.filter(
          (column) =>
            column.defaultVisible &&
            !known.includes(column.key) &&
            !visible.includes(column.key),
        ).map((column) => column.key);
        if (visible.length + fresh.length) return [...visible, ...fresh];
      }
    }
  } catch {
    // Corrupt or unavailable storage falls back to the shipped defaults.
  }
  return DEFAULT_COLUMNS;
}

function saveVisibleColumns(visible: SortKey[]) {
  try {
    localStorage.setItem(
      COLUMNS_KEY,
      JSON.stringify({ visible, known: COLUMNS.map((column) => column.key) }),
    );
  } catch {
    // The in-memory preference still works when storage is unavailable.
  }
}

function valueFor(row: PairOverviewRow, key: SortKey): string | number {
  switch (key) {
    case "pair":
      return row.pair;
    case "status":
      return row.status === "prod" ? 2 : row.status === "dev" ? 1 : 0;
    case "corpus_words":
      return row.corpus.word_count;
    case "associations":
      return row.corpus.association_count;
    case "word_info_version":
      return row.word_info.prompt_versions.join(",");
    case "word_info_count":
      return row.word_info.entry_count;
    case "keywords":
      return row.keywords.verified_word_count;
    case "starter_pack":
      return row.starter_pack.card_count;
    case "dict_shipped":
      return row.dict_pack.shipped == null ? -1 : Number(row.dict_pack.shipped);
    case "dict_entries":
      return row.dict_pack.entry_count ?? -1;
    case "usage_7d":
      return row.usage.cards_served_7d;
    case "usage_30d":
      return row.usage.cards_served_30d;
    case "default":
      return 0;
  }
}

function compareValues(a: string | number, b: string | number): number {
  return typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b), undefined, {
        numeric: true,
        sensitivity: "base",
      });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

export default function PairsPage() {
  const { activePair } = useAdminPair({ readUrl: false });
  const [rows, setRows] = useState<PairOverviewRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingPair, setSavingPair] = useState<string | null>(null);
  const [sort, setSort] = useState<{
    key: SortKey;
    direction: "asc" | "desc";
  }>({ key: "default", direction: "desc" });
  const [visible, setVisible] = useState<SortKey[]>(DEFAULT_COLUMNS);
  const [dragKey, setDragKey] = useState<SortKey | null>(null);
  const [dragOverKey, setDragOverKey] = useState<SortKey | null>(null);

  useEffect(() => {
    setVisible(loadVisibleColumns());
    let cancelled = false;
    fetchPairOverview().then(
      (data) => {
        if (!cancelled) setRows(data.pairs);
      },
      (reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const columns = useMemo(
    () =>
      visible
        .map((key) => COLUMNS.find((column) => column.key === key))
        .filter((column): column is Column => column !== undefined),
    [visible],
  );

  const sortedRows = useMemo(() => {
    if (!rows) return [];
    return rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        if (sort.key === "default") {
          const status = Number(b.row.status === "prod") - Number(a.row.status === "prod");
          if (status) return status;
          const associations =
            b.row.corpus.association_count - a.row.corpus.association_count;
          return associations || a.index - b.index;
        }
        const comparison = compareValues(
          valueFor(a.row, sort.key),
          valueFor(b.row, sort.key),
        );
        return (sort.direction === "asc" ? comparison : -comparison) || a.index - b.index;
      })
      .map(({ row }) => row);
  }, [rows, sort]);

  function toggleSort(key: SortKey) {
    setSort((current) =>
      current.key === key
        ? {
            key,
            direction: current.direction === "desc" ? "asc" : "desc",
          }
        : { key, direction: key === "pair" ? "asc" : "desc" },
    );
  }

  function toggleColumn(key: SortKey) {
    setVisible((current) => {
      let next: SortKey[];
      if (current.includes(key)) {
        if (current.length === 1) return current;
        next = current.filter((item) => item !== key);
      } else {
        const canonical = COLUMNS.map((column) => column.key);
        const at = current.reduce(
          (position, item, index) =>
            canonical.indexOf(item) < canonical.indexOf(key)
              ? index + 1
              : position,
          0,
        );
        next = [...current.slice(0, at), key, ...current.slice(at)];
      }
      saveVisibleColumns(next);
      return next;
    });
  }

  function moveColumn(fromKey: SortKey, toKey: SortKey) {
    setVisible((current) => {
      const from = current.indexOf(fromKey);
      const to = current.indexOf(toKey);
      if (from < 0 || to < 0 || from === to) return current;
      const next = [...current];
      next.splice(to, 0, ...next.splice(from, 1));
      saveVisibleColumns(next);
      return next;
    });
  }

  async function changeStatus(
    row: PairOverviewRow,
    nextStatus: PairOverviewRow["status"],
  ) {
    if (!rows || savingPair) return;
    if (nextStatus === row.status) return;
    const nextRows = rows
      .map((item) =>
        item.pair === row.pair ? { ...item, status: nextStatus } : item,
      );
    const prodPairs = nextRows
      .filter((item) => item.status === "prod")
      .map((item) => item.pair);
    const disabledPairs = nextRows
      .filter((item) => item.status === "disabled")
      .map((item) => item.pair);

    setSavingPair(row.pair);
    setError(null);
    setNotice(null);
    try {
      await updatePairStatuses(prodPairs, disabledPairs);
      setRows(nextRows);
      setNotice(`${row.pair} is now ${nextStatus}.`);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSavingPair(null);
    }
  }

  function renderTable(tableRows: PairOverviewRow[]) {
    return (
      <div className="lab-table-scroll">
        <table className="lab-table pairs-table">
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  draggable
                  title="Drag to re-arrange"
                  onDragStart={(event) => {
                    setDragKey(column.key);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", column.key);
                  }}
                  onDragOver={(event) => {
                    if (dragKey && dragKey !== column.key) {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setDragOverKey(column.key);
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
                  className={[
                    column.numeric ? "num" : "",
                    "pairs-draggable",
                    dragKey === column.key ? "dragging" : "",
                    dragOverKey === column.key && dragKey !== column.key
                      ? "drop-target"
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <button
                    type="button"
                    className={sort.key === column.key ? "active" : undefined}
                    onClick={() => toggleSort(column.key)}
                  >
                    {column.label}
                    {sort.key === column.key
                      ? sort.direction === "desc"
                        ? " ↓"
                        : " ↑"
                      : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tableRows.map((row) => (
              <tr
                key={row.pair}
                className={[
                  row.status === "dev" ? "pairs-dev-row" : "",
                  row.status === "disabled" ? "pairs-disabled-row" : "",
                  row.pair === activePair ? "pairs-active-row" : "",
                ].filter(Boolean).join(" ")}
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={column.numeric ? "num" : undefined}
                  >
                    {column.key === "status" ? (
                      <span
                        className="pairs-status-control"
                        aria-label={`Status for ${row.pair}`}
                      >
                        {(["prod", "dev", "disabled"] as const).map((status) => (
                          <button
                            key={status}
                            type="button"
                            className={row.status === status ? "active" : ""}
                            disabled={savingPair !== null}
                            aria-pressed={row.status === status}
                            onClick={() => void changeStatus(row, status)}
                          >
                            {status}
                          </button>
                        ))}
                      </span>
                    ) : column.key === "pair" ? (
                      <span className="pairs-pair-cell">
                        {column.render(row)}
                        {row.pair === activePair && (
                          <span className="pairs-active-badge">active</span>
                        )}
                      </span>
                    ) : (
                      column.render(row)
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <>
      <h1>Pairs</h1>
      <p className="admin-intro">
        Compare content readiness and usage across every supported language
        pair. Status changes take effect immediately.
      </p>

      <section className="admin-pane">
        <div className="pairs-tools">
          <span className="admin-muted">
            {rows ? `${rows.length} pairs` : "Loading…"}
          </span>
          <button
            type="button"
            className="pairs-default-sort"
            disabled={sort.key === "default"}
            onClick={() => setSort({ key: "default", direction: "desc" })}
          >
            Default sort
          </button>
          <details className="pairs-column-picker">
            <summary>Columns</summary>
            <div className="pairs-column-menu">
              {COLUMNS.map((column) => (
                <label key={column.key}>
                  <input
                    type="checkbox"
                    checked={visible.includes(column.key)}
                    disabled={
                      visible.length === 1 && visible.includes(column.key)
                    }
                    onChange={() => toggleColumn(column.key)}
                  />
                  {column.label}
                </label>
              ))}
            </div>
          </details>
        </div>

        {error && <p className="admin-error">{error}</p>}
        {notice && <p className="pairs-notice">{notice}</p>}

        {rows && renderTable(sortedRows.filter((row) => row.status !== "disabled"))}
        {rows && sortedRows.some((row) => row.status === "disabled") && (
          <details className="pairs-disabled-group">
            <summary>
              Disabled pairs (
              {sortedRows.filter((row) => row.status === "disabled").length})
            </summary>
            {renderTable(sortedRows.filter((row) => row.status === "disabled"))}
          </details>
        )}
      </section>
    </>
  );
}
