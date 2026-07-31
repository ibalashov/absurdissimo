"use client";

// Fast keyboard-only review panel for keyword candidates (VocabCards #656).
// Anki-style: one candidate at a time, physical-key shortcuts (layout-
// independent via event.code, so a Russian layout works), instant advance.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  addManualKeyword, fetchKeywordReviewQueue, postKeywordReview,
  type ReviewQueueItem, type ReviewVerdict,
} from "@/lib/admin";
import { languageFlag, languageName } from "@/lib/api";
import { useAdminPair } from "@/lib/useAdminPair";
import ReviewTabs from "../../ReviewTabs";
import "./review.css";

// Enter opens the write-your-own composer (VocabCards #733) instead of
// approving; approve keeps A / 1 / Up, so no verdict lost a shortcut.
const VERDICT_BY_CODE: Record<string, ReviewVerdict> = {
  KeyA: "approve", Digit1: "approve", Numpad1: "approve", ArrowUp: "approve",
  KeyS: "unsure", Digit2: "unsure", Numpad2: "unsure",
  Space: "unsure", ArrowRight: "unsure",
  KeyD: "reject", Digit3: "reject", Numpad3: "reject",
  Backspace: "reject", Delete: "reject", ArrowDown: "reject",
};
const UNDO_CODES = new Set(["KeyZ", "ArrowLeft"]);
const COMPOSE_CODES = new Set(["Enter", "NumpadEnter"]);
const REFILL_BELOW = 20;
const BATCH = 100;

interface Done {
  item: ReviewQueueItem;
  verdict: ReviewVerdict;
}

export default function KeywordReviewPage() {
  const { pairs, pair, setPair, error: pairError } = useAdminPair();
  const [queue, setQueue] = useState<ReviewQueueItem[] | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [history, setHistory] = useState<Done[]>([]);
  const [tally, setTally] = useState({ approve: 0, unsure: 0, reject: 0 });
  const [error, setError] = useState<string | null>(null);
  const seen = useRef<Set<number>>(new Set());
  const loading = useRef(false);
  // Write-your-own keyword (#733): Enter opens the composer, Esc discards it,
  // Enter inside it saves. `mine` is what was added this session, per word.
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [mine, setMine] = useState<Record<string, string[]>>({});

  const load = useCallback(async (reset: boolean) => {
    if (!pair || loading.current) return;
    loading.current = true;
    try {
      const data = await fetchKeywordReviewQueue(pair, BATCH);
      setRemaining(data.remaining);
      const fresh = data.items.filter((item) => !seen.current.has(item.id));
      setQueue((current) => (reset || current === null ? fresh
        : [...current, ...fresh.filter((item) =>
            !current.some((queued) => queued.id === item.id))]));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      loading.current = false;
    }
  }, [pair]);

  useEffect(() => {
    seen.current = new Set();
    setQueue(null);
    setHistory([]);
    setTally({ approve: 0, unsure: 0, reject: 0 });
    setMine({});
    setComposing(false);
    setDraft("");
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair]);

  const judge = useCallback((verdict: ReviewVerdict) => {
    setQueue((current) => {
      if (!current || current.length === 0) return current;
      const [item, ...rest] = current;
      seen.current.add(item.id);
      setHistory((h) => [...h, { item, verdict }]);
      setTally((t) => ({ ...t, [verdict]: t[verdict] + 1 }));
      setRemaining((n) => Math.max(0, n - 1));
      postKeywordReview(item.id, verdict).catch((err) => {
        setError(`${item.keyword}: ${err instanceof Error ? err.message : err}`);
        setQueue((q) => (q ? [item, ...q] : [item]));
        setTally((t) => ({ ...t, [verdict]: t[verdict] - 1 }));
        setHistory((h) => h.filter((d) => d.item.id !== item.id));
      });
      if (rest.length < REFILL_BELOW) void load(false);
      return rest;
    });
  }, [load]);

  const undo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const last = h[h.length - 1];
      setTally((t) => ({ ...t, [last.verdict]: t[last.verdict] - 1 }));
      setRemaining((n) => n + 1);
      setQueue((q) => (q ? [last.item, ...q] : [last.item]));
      return h.slice(0, -1);
    });
  }, []);

  const current = queue?.[0] ?? null;

  // Save the typed keyword for the word on screen. The server stores it
  // verified at rank 0 with a human origin, so it needs no verdict — and if it
  // matches a row still queued (the one on screen, or a later candidate for
  // the same word), that row is now verified and leaves the queue.
  const saveManual = useCallback(async () => {
    const keyword = draft.trim();
    if (!current || !keyword || saving) return;
    const word = current.word;
    setSaving(true);
    try {
      const row = await addManualKeyword({ pair, word, keyword });
      setMine((m) => ({
        ...m,
        [word]: [...(m[word] ?? []).filter((k) => k !== row.keyword), row.keyword],
      }));
      if (queue?.some((item) => item.id === row.id)) {
        seen.current.add(row.id);
        setQueue((q) => (q ? q.filter((item) => item.id !== row.id) : q));
        setRemaining((n) => Math.max(0, n - 1));
      }
      setDraft("");
      setComposing(false);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [current, draft, pair, queue, saving]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // While the composer is open it owns the keyboard — its own handler
      // takes Enter and Esc, and no verdict may fire behind it.
      if (composing) return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
      const verdict = VERDICT_BY_CODE[event.code];
      if (verdict) {
        event.preventDefault();
        judge(verdict);
      } else if (UNDO_CODES.has(event.code)) {
        event.preventDefault();
        undo();
      } else if (COMPOSE_CODES.has(event.code) && current) {
        event.preventDefault();
        setComposing(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [composing, current, judge, undo]);
  return <section className="admin-section">
    <h1>Keyword review</h1>
    <p className="admin-muted review-intro">One candidate at a time — keyboard only. Verdicts
      save instantly; <strong>don&rsquo;t know</strong> leaves the keyword serving
      as a candidate but takes it off the queue. <kbd>⏎</kbd> writes your own
      keyword for the word on screen: it serves ahead of every generated one and
      stays marked as yours.</p>
    <ReviewTabs pair={pair} />
    <div className="admin-toolbar">
      <select className="admin-input" aria-label="Language pair" value={pair}
        onChange={(e) => setPair(e.target.value)}>
        {(pairs ?? []).map((item) =>
          <option key={item.pair} value={item.pair}>
            {languageFlag(item.source_language) ?? ""} {languageName(item.source_language)}
            {" → "}
            {languageFlag(item.target_language) ?? ""} {languageName(item.target_language)}
          </option>)}
      </select>
      <span className="review-tally">
        <span className="ok">✓ {tally.approve}</span>
        <span className="meh">? {tally.unsure}</span>
        <span className="bad">✗ {tally.reject}</span>
        <span className="admin-muted">{remaining.toLocaleString("en-US")} left</span>
      </span>
    </div>
    {(pairError || error) && <p className="admin-error">{pairError || error}</p>}
    {queue === null && <p className="admin-muted">Loading queue…</p>}
    {queue !== null && !current && <div className="review-done">
      <p>Queue empty — nothing unreviewed for this pair.</p>
      <p className="admin-muted">Session: {tally.approve} approved,
        {" "}{tally.unsure} don&rsquo;t know, {tally.reject} rejected.</p>
    </div>}
    {current && <div className="review-card" key={current.id}>
      <div className="review-word">
        <span className="review-emoji">{current.emoji ?? ""}</span>
        <span className="review-headword">{current.word}</span>
        {current.transcription && <span className="review-ipa">/{current.transcription}/</span>}
        {current.transcription_uk &&
          current.transcription_uk !== current.transcription && (
            <span className="review-ipa">· 🇬🇧 /{current.transcription_uk}/</span>
          )}
      </div>
      {current.definition && <div className="review-meaning">{current.definition}</div>}
      <div className="review-keyword" lang="ru">
        {current.keyword}
        {(current.accent === "us" || current.accent === "uk") && (
          <span
            className="review-accent-badge"
            title={`anchored on the ${current.accent === "us" ? "American" : "British"} pronunciation`}
          >
            {current.accent === "us" ? "🇺🇸" : "🇬🇧"}
          </span>
        )}
      </div>
      <div className="review-rank admin-muted">
        serve rank {current.rank ?? "—"}
      </div>
      {(mine[current.word] ?? []).length > 0 && <div className="review-mine">
        <span className="admin-muted">yours</span>
        {(mine[current.word] ?? []).map((keyword) =>
          <span className="review-mine-chip" key={keyword} lang="ru">{keyword}</span>)}
      </div>}
      {composing ? <div className="review-compose">
        <input
          className="admin-input review-compose-input"
          autoFocus
          lang="ru"
          disabled={saving}
          placeholder={`your own keyword for “${current.word}”`}
          aria-label={`Your own keyword for ${current.word}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;  // mid-IME Enter commits text
            if (e.key === "Enter") {
              e.preventDefault();
              void saveManual();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDraft("");
              setComposing(false);
            }
          }}
        />
        <span className="admin-muted">
          {saving ? "saving…" : <><kbd>⏎</kbd> save · <kbd>esc</kbd> discard</>}
        </span>
      </div> : <button type="button" className="review-compose-open admin-muted"
        onClick={() => setComposing(true)}>
        <kbd>⏎</kbd> write your own keyword
      </button>}
    </div>}
    <div className="review-hints admin-muted">
      <span><kbd>A</kbd> <kbd>↑</kbd> approve</span>
      <span><kbd>S</kbd> <kbd>␣</kbd> <kbd>→</kbd> don&rsquo;t know</span>
      <span><kbd>D</kbd> <kbd>⌫</kbd> <kbd>↓</kbd> reject</span>
      <span><kbd>Z</kbd> <kbd>←</kbd> undo</span>
      <span><kbd>⏎</kbd> write your own</span>
      <span className="review-hints-alt">(or 1 / 2 / 3 — physical keys, any layout)</span>
    </div>
  </section>;
}
