"use client";

// By-word view of the keyword store (VocabCards #729). The flat Keywords table
// is one row per (word, keyword); this is the rollup above it — one row per
// word, with its keyword counts by status, what it currently serves, and how
// many cards its keywords carry. Unpaged: a pair holds a few hundred words, so
// AdminTable sorts and the search filters server-side.

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateTime, languageFlag, languageName } from "@/lib/api";
import { fetchAdminKeywordWords, type AdminKeywordWord } from "@/lib/admin";
import { useAdminPair } from "@/lib/useAdminPair";
import AdminTable, { type AdminTableColumn } from "../../AdminTable";
import KeywordTabs from "../KeywordTabs";

const integer = (value: number) => value.toLocaleString("en-US");

const COLUMNS: AdminTableColumn<AdminKeywordWord>[] = [
  {
    key: "word",
    label: "Word",
    sortValue: (row) => row.word,
    render: (row) => (
      <Link className="keywords-word-link" href={`/admin/keywords?q=${encodeURIComponent(row.word)}`}>
        {row.word}
      </Link>
    ),
  },
  {
    key: "status",
    label: "Serves",
    title: "A verified keyword wins; an unchecked candidate still serves; otherwise nothing is left to serve",
    sortValue: (row) => row.status,
    render: (row) => <span className={`word-info-status ${row.status}`}>{row.status}</span>,
  },
  {
    key: "total",
    label: "Keywords",
    numeric: true,
    sortValue: (row) => row.total,
    render: (row) => integer(row.total),
  },
  {
    key: "verified",
    label: "Verified",
    numeric: true,
    sortValue: (row) => row.verified,
    render: (row) => integer(row.verified),
  },
  {
    key: "candidate",
    label: "Candidates",
    numeric: true,
    sortValue: (row) => row.candidate,
    render: (row) => integer(row.candidate),
  },
  {
    key: "rejected",
    label: "Rejected",
    numeric: true,
    sortValue: (row) => row.rejected,
    render: (row) => integer(row.rejected),
  },
  {
    key: "usable",
    label: "Usable",
    title: "Verified keywords plus candidates the deterministic check did not flag — what generation can pick from",
    numeric: true,
    sortValue: (row) => row.usable + row.verified,
    render: (row) => integer(row.usable + row.verified),
  },
  {
    key: "unreviewed",
    label: "Unreviewed",
    title: "Usable candidates still waiting in the review queue",
    numeric: true,
    sortValue: (row) => row.unreviewed,
    render: (row) => integer(row.unreviewed),
  },
  {
    key: "used_in_cards",
    label: "Used in cards",
    numeric: true,
    sortValue: (row) => row.used_in_cards,
    render: (row) => integer(row.used_in_cards),
  },
  {
    key: "last_created",
    label: "Last keyword (UTC)",
    sortValue: (row) => row.last_created,
    render: (row) => formatDateTime(row.last_created),
  },
];

export default function KeywordsByWordPage() {
  const { pairs: loadedPairs, pair, setPair, error: pairsError } = useAdminPair();
  const pairs = loadedPairs ?? [];
  const [qDraft, setQDraft] = useState("");
  const [q, setQ] = useState("");
  const [words, setWords] = useState<AdminKeywordWord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (pairsError) setError(pairsError); }, [pairsError]);
  useEffect(() => {
    if (qDraft === q) return;
    const timer = setTimeout(() => setQ(qDraft.trim()), 300);
    return () => clearTimeout(timer);
  }, [qDraft, q]);

  const refresh = useCallback(async () => {
    if (!pair) return;
    try {
      const fresh = await fetchAdminKeywordWords(pair, q);
      setWords(fresh.items);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }, [pair, q]);
  useEffect(() => { void refresh(); }, [refresh]);

  // Word-level totals, the counterpart to the Keywords page's per-status chips:
  // there they count keyword rows, here they count the words behind them.
  const stats = useMemo(() => {
    const base = { words: 0, verified: 0, candidate: 0, rejected: 0, unreviewed: 0 };
    for (const row of words ?? []) {
      base.words += 1;
      base[row.status] += 1;
      base.unreviewed += row.unreviewed;
    }
    return base;
  }, [words]);

  return <>
    <h1>Keywords</h1>
    <p className="admin-intro">One row per word: how many keywords it carries in each status, what it serves today, and how much of it is still unreviewed.</p>
    <KeywordTabs />
    <div className="keywords-toolbar">
      <select className="admin-input" aria-label="Language pair" value={pair} onChange={(e) => setPair(e.target.value)}>
        {!pairs.length && <option value="">loading pairs…</option>}
        {pairs.map((item) => <option key={item.pair} value={item.pair}>{languageFlag(item.source_language) ?? ""} {languageName(item.source_language)} → {languageFlag(item.target_language) ?? ""} {languageName(item.target_language)}</option>)}
      </select>
      <input className="admin-input" type="search" aria-label="Word search" placeholder="word contains…" value={qDraft} onChange={(e) => setQDraft(e.target.value)} />
    </div>
    <div className="keywords-counts" aria-label="Word counts">
      <span className="word-info-status" title="Words with at least one keyword">words {words ? integer(stats.words) : "—"}</span>
      <span className="word-info-status verified" title="Words serving an admin-verified keyword">verified {words ? integer(stats.verified) : "—"}</span>
      <span className="word-info-status candidate" title="Words serving an unchecked candidate — no verified keyword yet">candidate {words ? integer(stats.candidate) : "—"}</span>
      <span className="word-info-status rejected" title="Words with nothing left to serve">nothing {words ? integer(stats.rejected) : "—"}</span>
      <span className="word-info-status" title="Usable candidates still waiting in the review queue">unreviewed {words ? integer(stats.unreviewed) : "—"}</span>
    </div>
    {error && <p className="admin-error">{error}</p>}
    {!words && !error && <p className="admin-muted">Loading words…</p>}
    {words && <AdminTable
      columns={COLUMNS}
      rows={words}
      rowKey={(row) => row.word}
      storageKey="admin.keywords.words.v1"
      defaultSort={{ key: "last_created", direction: "desc" }}
      tools={<span className="admin-muted">{integer(stats.words)} words</span>}
      empty={<p className="admin-muted">Nothing matches this search.</p>}
    />}
  </>;
}
