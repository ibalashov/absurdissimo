"use client";

// Fast keyboard-only review panel for keyword candidates (VocabCards #656).
// Anki-style: one candidate at a time, physical-key shortcuts (layout-
// independent via event.code, so a Russian layout works), instant advance.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  addManualKeyword, fetchAdminKeywords, fetchKeywordReviewQueue,
  postKeywordReview,
  type AdminKeyword, type KeywordStatus, type ReviewQueueItem,
  type ReviewVerdict,
} from "@/lib/admin";
import { languageFlag, languageName } from "@/lib/api";
import { useAdminPair } from "@/lib/useAdminPair";
import ReviewTabs from "../../ReviewTabs";
import "./review.css";

// Enter opens the write-your-own composer (VocabCards #733) instead of
// approving; approve keeps A / 1 / Up, so no verdict lost a shortcut.
// Left/right only browse: ← shows cards already judged this session (their
// verdict displayed), → steps forward toward the live queue. Arrows never
// post anything — a verdict key while looking back re-judges that card in
// place. Z stays undo: revoke the last verdict and requeue the card.
const VERDICT_BY_CODE: Record<string, ReviewVerdict> = {
  KeyA: "approve", Digit1: "approve", Numpad1: "approve", ArrowUp: "approve",
  KeyS: "unsure", Digit2: "unsure", Numpad2: "unsure", Space: "unsure",
  KeyD: "reject", Digit3: "reject", Numpad3: "reject",
  Backspace: "reject", Delete: "reject", ArrowDown: "reject",
};
const VERDICT_LABEL: Record<ReviewVerdict, string> = {
  approve: "approved", unsure: "unclear", reject: "rejected",
};
const UNDO_CODES = new Set(["KeyZ"]);
const BACK_CODES = new Set(["ArrowLeft"]);
const FORWARD_CODES = new Set(["ArrowRight"]);
const COMPOSE_CODES = new Set(["Enter", "NumpadEnter"]);
const REFILL_BELOW = 20;
const BATCH = 100;

// What a verdict does to the row's stored status — the server's REVIEW_STATUS
// mapping, mirrored so the side panel reflects this session's verdicts without
// refetching.
const STATUS_BY_VERDICT: Record<ReviewVerdict, KeywordStatus> = {
  approve: "verified", unsure: "candidate", reject: "rejected",
};

// The order keywords serve in: verified first, then rank (unranked last),
// then age.
const serveOrder = (a: AdminKeyword, b: AdminKeyword) =>
  Number(a.status !== "verified") - Number(b.status !== "verified")
  || Number(a.rank === null) - Number(b.rank === null)
  || (a.rank ?? 0) - (b.rank ?? 0)
  || a.created_at.localeCompare(b.created_at);

// The server stores check_verdict only when a check knocks the candidate out
// ("rejected by keyword_check…", the review-stats sink); null means passed.
// Any value at all therefore means: not serving and not in the review queue.
const checkFailed = (value: AdminKeyword["check_verdict"]) => value !== null;

// The review queue's server order: unreviewed rows before unclear revisits
// (VocabCards#749), then by word, ranked rows first, then rank, then age.
// Refills must splice stragglers (candidates generated after an earlier
// fetch) into place — appending them would visit words out of order and
// leave the current word's tail for much later.
const queueOrder = (a: ReviewQueueItem, b: ReviewQueueItem) =>
  Number(a.revisit ?? false) - Number(b.revisit ?? false)
  || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0)
  || Number(a.rank === null) - Number(b.rank === null)
  || (a.rank ?? 0) - (b.rank ?? 0);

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
  // Side panel: every keyword stored for the word on screen, any status.
  // Fetched once per word; this session's verdicts are overlaid at render
  // time from `history`, so judging through a word's candidates updates the
  // panel instantly and undo reverts it.
  const [siblings, setSiblings] = useState<AdminKeyword[] | null>(null);
  // Browsing cursor: how many steps back into `history` the view is.
  // 0 = the live queue head; nothing is posted or revoked by moving it.
  const [back, setBack] = useState(0);

  const load = useCallback(async (reset: boolean) => {
    if (!pair || loading.current) return;
    loading.current = true;
    try {
      const data = await fetchKeywordReviewQueue(pair, BATCH);
      setRemaining(data.remaining);
      const fresh = data.items.filter((item) => !seen.current.has(item.id));
      setQueue((current) => {
        if (reset || current === null || current.length === 0) {
          return fresh.sort(queueOrder);
        }
        // Pin the card on screen — a refill must never swap it mid-look —
        // and sort everything behind it into server order.
        const [head, ...rest] = current;
        const tail = [...rest, ...fresh.filter((item) => item.id !== head.id
          && !rest.some((queued) => queued.id === item.id))];
        return [head, ...tail.sort(queueOrder)];
      });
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
    setBack(0);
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
    setBack(0);
    setHistory((h) => {
      if (h.length === 0) return h;
      const last = h[h.length - 1];
      setTally((t) => ({ ...t, [last.verdict]: t[last.verdict] - 1 }));
      setRemaining((n) => n + 1);
      setQueue((q) => (q ? [last.item, ...q] : [last.item]));
      return h.slice(0, -1);
    });
  }, []);

  // A verdict key while browsing re-judges the viewed card in place: the
  // stored verdict flips (re-posted; the server overwrites), tallies shift,
  // and the view steps forward. The queue itself is untouched.
  const rejudge = useCallback((verdict: ReviewVerdict) => {
    const done = history[history.length - back];
    if (!done) return;
    const prev = done.verdict;
    if (prev !== verdict) {
      setHistory((h) => h.map((e) =>
        e.item.id === done.item.id ? { ...e, verdict } : e));
      setTally((t) => ({ ...t, [prev]: t[prev] - 1, [verdict]: t[verdict] + 1 }));
      postKeywordReview(done.item.id, verdict).catch((err) => {
        setError(`${done.item.keyword}: ${err instanceof Error ? err.message : err}`);
        setHistory((h) => h.map((e) =>
          e.item.id === done.item.id ? { ...e, verdict: prev } : e));
        setTally((t) => ({ ...t, [prev]: t[prev] + 1, [verdict]: t[verdict] - 1 }));
      });
    }
    setBack((b) => Math.max(0, b - 1));
  }, [history, back]);

  const goBack = useCallback(() => {
    setBack((b) => Math.min(b + 1, history.length));
  }, [history.length]);
  const goForward = useCallback(() => setBack((b) => Math.max(0, b - 1)), []);

  const viewing = back > 0 ? history[history.length - back] ?? null : null;
  const current = viewing?.item ?? queue?.[0] ?? null;
  const word = current?.word ?? null;
  const queuedIds = new Set((queue ?? []).map((item) => item.id));

  useEffect(() => {
    setSiblings(null);
    if (!word || !pair) return;
    let cancelled = false;
    // The admin listing's q is a substring match over word and keyword, so
    // filter to the exact word; one word carries well under a page of rows.
    fetchAdminKeywords({ pair, status: "all", q: word, page_size: 200 })
      .then((data) => {
        if (cancelled) return;
        setSiblings(data.items.filter((row) => row.word === word).sort(serveOrder));
      })
      .catch((err) => {
        if (cancelled) return;
        setSiblings([]);
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => { cancelled = true; };
  }, [word, pair]);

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
      // Verified at rank 0, so it serves first — prepend in the side panel.
      setSiblings((s) => (s && row.word === word
        ? [row, ...s.filter((r) => r.id !== row.id)] : s));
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
        if (back > 0) rejudge(verdict);
        else judge(verdict);
      } else if (UNDO_CODES.has(event.code)) {
        event.preventDefault();
        undo();
      } else if (BACK_CODES.has(event.code)) {
        event.preventDefault();
        goBack();
      } else if (FORWARD_CODES.has(event.code)) {
        event.preventDefault();
        goForward();
      } else if (COMPOSE_CODES.has(event.code) && current) {
        event.preventDefault();
        setComposing(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [composing, current, back, judge, rejudge, undo, goBack, goForward]);
  return <section className="admin-section">
    <h1>Keyword review</h1>
    <p className="admin-muted review-intro">One candidate at a time — keyboard only. Verdicts
      save instantly; <strong>unclear</strong> leaves the keyword serving as a
      candidate and sends it to the back of the queue, so it comes round again
      once everything unreviewed is done. <kbd>←</kbd>/<kbd>→</kbd> browse
      back and forth through what you&rsquo;ve judged without changing anything —
      press a verdict key on a browsed card to re-judge it. <kbd>⏎</kbd> writes
      your own keyword for the word on screen: it serves ahead of every generated
      one and stays marked as yours.</p>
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
        {" "}{tally.unsure} unclear, {tally.reject} rejected.</p>
    </div>}
    {current && <div className="review-layout">
    <div className={`review-card${viewing ? " is-viewing" : ""}`} key={current.id}>
      {viewing && <div className="review-viewing">
        {back === 1 ? "1 card back" : `${back} cards back`} · you said{" "}
        <strong>{VERDICT_LABEL[viewing.verdict]}</strong> — a verdict key
        changes it, <kbd>→</kbd> steps forward
      </div>}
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
        {current.revisit && <span className="review-revisit"
          title="you marked this unclear before — it came back once the unreviewed queue ran out">
          ↩ second look</span>}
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
    </div>
    <aside className="review-side" aria-label={`All keywords for ${current.word}`}>
      <h2 className="review-side-title">All keywords
        {" · "}<span className="review-side-word">{current.word}</span></h2>
      {siblings === null && <p className="admin-muted">Loading…</p>}
      {siblings !== null && siblings.length === 0 &&
        <p className="admin-muted">Nothing stored for this word.</p>}
      {siblings !== null && siblings.length > 0 && <ul className="review-side-list">
        {siblings.map((row) => {
          const done = history.find((d) => d.item.id === row.id);
          const status = done ? STATUS_BY_VERDICT[done.verdict] : row.status;
          // A check-passed candidate that isn't in the fetched queue was
          // marked unclear in an earlier session — it'll come round at the
          // queue tail (VocabCards#749). Mark it, or the queue looks like it
          // skips panel rows.
          const offQueue = !done && status === "candidate"
            && row.check_verdict === null && !queuedIds.has(row.id);
          return <li key={row.id}
            className={`review-side-row${row.id === current.id ? " current" : ""}`}>
            <span className="review-side-keyword" lang="ru">
              {row.keyword}
              {row.origin === "human" && <span title="written by you"> ✍️</span>}
            </span>
            <span className="review-side-meta">
              {row.rank !== null &&
                <span className="admin-muted" title="serve rank">#{row.rank}</span>}
              {row.used_in_cards > 0 &&
                <span className="admin-muted"
                  title={`used in ${row.used_in_cards} card${row.used_in_cards === 1 ? "" : "s"}`}>
                  ▦ {row.used_in_cards}</span>}
              {checkFailed(row.check_verdict) &&
                <span className="review-side-check"
                  title={`auto-check: ${String(row.check_verdict)}`}>auto ✗</span>}
              {offQueue &&
                <span className="admin-muted"
                  title="marked unclear in an earlier session — returns at the queue tail">
                  unclear ↩</span>}
              <span className={`word-info-status ${status}`}>{status}</span>
              {done && <span className="review-side-fresh"
                title="verdict from this session">●</span>}
            </span>
          </li>;
        })}
      </ul>}
    </aside>
    </div>}
    <div className="review-hints admin-muted">
      <span><kbd>A</kbd> <kbd>↑</kbd> approve</span>
      <span><kbd>S</kbd> <kbd>␣</kbd> unclear</span>
      <span><kbd>D</kbd> <kbd>⌫</kbd> <kbd>↓</kbd> reject</span>
      <span><kbd>←</kbd> <kbd>→</kbd> browse judged cards</span>
      <span><kbd>Z</kbd> undo</span>
      <span><kbd>⏎</kbd> write your own</span>
      <span className="review-hints-alt">(or 1 / 2 / 3 — physical keys, any layout)</span>
    </div>
  </section>;
}
