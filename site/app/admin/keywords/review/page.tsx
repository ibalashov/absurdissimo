"use client";

// Fast keyboard-only review panel for keyword candidates (VocabCards #656).
// Anki-style: one candidate at a time, physical-key shortcuts (layout-
// independent via event.code, so a Russian layout works), instant advance.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchKeywordReviewQueue, postKeywordReview,
  type ReviewQueueItem, type ReviewVerdict,
} from "@/lib/admin";
import { languageFlag, languageName } from "@/lib/api";
import { useAdminPair } from "@/lib/useAdminPair";
import ReviewTabs from "../../ReviewTabs";
import "./review.css";

const VERDICT_BY_CODE: Record<string, ReviewVerdict> = {
  KeyA: "approve", Digit1: "approve", Numpad1: "approve",
  Enter: "approve", NumpadEnter: "approve", ArrowUp: "approve",
  KeyS: "unsure", Digit2: "unsure", Numpad2: "unsure",
  Space: "unsure", ArrowRight: "unsure",
  KeyD: "reject", Digit3: "reject", Numpad3: "reject",
  Backspace: "reject", Delete: "reject", ArrowDown: "reject",
};
const UNDO_CODES = new Set(["KeyZ", "ArrowLeft"]);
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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
      const verdict = VERDICT_BY_CODE[event.code];
      if (verdict) {
        event.preventDefault();
        judge(verdict);
      } else if (UNDO_CODES.has(event.code)) {
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [judge, undo]);

  const current = queue?.[0] ?? null;
  return <section className="admin-section">
    <h1>Keyword review</h1>
    <p className="admin-muted">One candidate at a time — keyboard only. Verdicts
      save instantly; <strong>don&rsquo;t know</strong> leaves the keyword serving
      as a candidate but takes it off the queue.</p>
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
    </div>}
    <div className="review-hints admin-muted">
      <span><kbd>A</kbd> <kbd>⏎</kbd> <kbd>↑</kbd> approve</span>
      <span><kbd>S</kbd> <kbd>␣</kbd> <kbd>→</kbd> don&rsquo;t know</span>
      <span><kbd>D</kbd> <kbd>⌫</kbd> <kbd>↓</kbd> reject</span>
      <span><kbd>Z</kbd> <kbd>←</kbd> undo</span>
      <span className="review-hints-alt">(or 1 / 2 / 3 — physical keys, any layout)</span>
    </div>
  </section>;
}
