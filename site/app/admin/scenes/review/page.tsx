"use client";

// Scene (card) review queue (VocabCards #707, epic #702). The sibling of the
// keyword review panel: one card at a time, rendered the way the app renders
// it (image, word, keyword, mnemonic), judged approve / don't know / reject
// with physical-key shortcuts so a Russian layout works unchanged.
//
// Reason tags are the point of this queue — they are what grounds the prompt
// hypotheses — so a reject blocks on picking one (the server requires it);
// "don't know" posts straight away and offers an optional tag afterwards, so
// the fast path stays one keystroke.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CARD_REVIEW_REASONS,
  adminImageUrl,
  fetchCardReviewQueue,
  postCardReview,
  type CardReviewQueueItem,
  type CardReviewReason,
  type ReviewVerdict,
} from "@/lib/admin";
import { languageFlag, languageName } from "@/lib/api";
import { useAdminPair } from "@/lib/useAdminPair";
import MnemonicText from "@/components/MnemonicText";
import ReviewTabs from "../../ReviewTabs";
import "./scene-review.css";

// Left/right only browse: ← shows cards already judged this session (their
// verdict displayed), → steps forward toward the live queue. Arrows never
// post anything — a verdict key while looking back re-judges that card in
// place. Z stays undo: revoke the last verdict and requeue the card.
const VERDICT_BY_CODE: Record<string, ReviewVerdict> = {
  KeyA: "approve", Digit1: "approve", Numpad1: "approve",
  Enter: "approve", NumpadEnter: "approve", ArrowUp: "approve",
  KeyS: "unsure", Digit2: "unsure", Numpad2: "unsure", Space: "unsure",
  KeyD: "reject", Digit3: "reject", Numpad3: "reject",
  Backspace: "reject", Delete: "reject", ArrowDown: "reject",
};
const VERDICT_LABEL: Record<ReviewVerdict, string> = {
  approve: "approved", unsure: "don’t know", reject: "rejected",
};
const UNDO_CODES = new Set(["KeyZ"]);
const BACK_CODES = new Set(["ArrowLeft"]);
const FORWARD_CODES = new Set(["ArrowRight"]);

// Reason shortcuts: a mnemonic letter each, plus 1..5 while the picker owns
// the keyboard (digits are verdicts everywhere else).
const REASON_META: Record<
  CardReviewReason,
  { label: string; code: string; key: string; hint: string }
> = {
  "weak-link": {
    label: "Weak link", code: "KeyW", key: "W",
    hint: "keyword and image don't hook onto each other",
  },
  "not-absurd": {
    label: "Not absurd", code: "KeyN", key: "N",
    hint: "plausible, forgettable scene",
  },
  "keyword-mismatch": {
    label: "Keyword mismatch", code: "KeyK", key: "K",
    hint: "the scene isn't about this keyword",
  },
  grammar: {
    label: "Grammar", code: "KeyG", key: "G",
    hint: "broken or unnatural target-language wording",
  },
  other: {
    label: "Other", code: "KeyO", key: "O",
    hint: "something else — worth a note in the digest",
  },
};
const REASON_BY_CODE: Record<string, CardReviewReason> = {
  ...Object.fromEntries(
    CARD_REVIEW_REASONS.map((reason) => [REASON_META[reason].code, reason]),
  ),
  ...Object.fromEntries(
    CARD_REVIEW_REASONS.map((reason, index) => [`Digit${index + 1}`, reason]),
  ),
};

// Cards carry a 1024² image each, so the batch is small and refills early.
const BATCH = 24;
const REFILL_BELOW = 8;
const PREFETCH_AHEAD = 3;
const MAX_PAGE_PROBES = 5;

interface Done {
  item: CardReviewQueueItem;
  verdict: ReviewVerdict;
  reason: CardReviewReason | null;
}

export default function SceneReviewPage() {
  const { pairs, pair, setPair, error: pairError } = useAdminPair();
  const [queue, setQueue] = useState<CardReviewQueueItem[] | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [history, setHistory] = useState<Done[]>([]);
  const [tally, setTally] = useState({ approve: 0, unsure: 0, reject: 0 });
  const [pending, setPending] = useState<ReviewVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seen = useRef<Set<number>>(new Set());
  const loading = useRef(false);
  const page = useRef(1);
  const cardRef = useRef<HTMLDivElement | null>(null);
  // State updaters must stay pure (StrictMode runs them twice), so every
  // handler reads the live queue and history from refs and does its POSTing
  // outside the updater.
  const queueRef = useRef<CardReviewQueueItem[] | null>(null);
  const historyRef = useRef<Done[]>([]);
  // Browsing cursor: how many steps back into `history` the view is.
  // 0 = the live queue head; nothing is posted or revoked by moving it.
  const [back, setBack] = useState(0);
  const backRef = useRef(0);

  // Fetches until it finds cards this session hasn't queued yet: rows leave
  // the server-side queue only once judged, so an already-queued page 1 means
  // the unseen ones are further in.
  const load = useCallback(
    async (reset: boolean) => {
      if (!pair || loading.current) return;
      loading.current = true;
      try {
        if (reset) {
          page.current = 1;
          queueRef.current = null;
        }
        for (let probe = 0; probe < MAX_PAGE_PROBES; probe += 1) {
          const data = await fetchCardReviewQueue(pair, page.current, BATCH);
          setRemaining(data.remaining);
          const fresh = data.items.filter((item) => !seen.current.has(item.id));
          const base = queueRef.current ?? [];
          const extra = fresh.filter(
            (item) => !base.some((queued) => queued.id === item.id),
          );
          const next = [...base, ...extra];
          queueRef.current = next;
          setQueue(next);
          setError(null);
          // A short page is the end of the queue; a full page of already-known
          // cards means step forward and look again.
          if (extra.length > 0 || data.items.length < BATCH) break;
          page.current += 1;
        }
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        loading.current = false;
      }
    },
    [pair],
  );

  useEffect(() => {
    seen.current = new Set();
    page.current = 1;
    queueRef.current = null;
    historyRef.current = [];
    backRef.current = 0;
    setBack(0);
    setQueue(null);
    setHistory([]);
    setPending(null);
    setTally({ approve: 0, unsure: 0, reject: 0 });
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair]);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);
  useEffect(() => {
    historyRef.current = history;
  }, [history]);
  useEffect(() => {
    backRef.current = back;
  }, [back]);

  const submit = useCallback(
    (verdict: ReviewVerdict, reason: CardReviewReason | null) => {
      const item = queueRef.current?.[0];
      if (!item) return;
      setPending(null);
      seen.current.add(item.id);
      const rest = (queueRef.current ?? []).slice(1);
      queueRef.current = rest;
      setQueue(rest);
      setHistory((h) => [...h, { item, verdict, reason }]);
      setTally((t) => ({ ...t, [verdict]: t[verdict] + 1 }));
      setRemaining((n) => Math.max(0, n - 1));
      postCardReview(item.id, verdict, reason).catch((err) => {
        // Put the card back where it was and undo the optimistic counters.
        setError(`${item.word}: ${err instanceof Error ? err.message : err}`);
        seen.current.delete(item.id);
        setQueue((q) => (q ? [item, ...q] : [item]));
        setTally((t) => ({ ...t, [verdict]: t[verdict] - 1 }));
        setHistory((h) => h.filter((done) => done.item.id !== item.id));
      });
      if (rest.length < REFILL_BELOW) void load(false);
    },
    [load],
  );

  // A verdict key while browsing re-judges the viewed card in place: the
  // stored verdict flips (re-posted; the server overwrites), tallies shift,
  // and the view steps forward. The queue itself is untouched.
  const rejudge = useCallback(
    (verdict: ReviewVerdict, reason: CardReviewReason | null) => {
      const done =
        historyRef.current[historyRef.current.length - backRef.current];
      if (!done) return;
      setPending(null);
      const prev = { verdict: done.verdict, reason: done.reason };
      if (prev.verdict !== verdict || prev.reason !== reason) {
        setHistory((h) => h.map((entry) =>
          entry.item.id === done.item.id ? { ...entry, verdict, reason } : entry));
        setTally((t) => ({
          ...t, [prev.verdict]: t[prev.verdict] - 1, [verdict]: t[verdict] + 1,
        }));
        postCardReview(done.item.id, verdict, reason).catch((err) => {
          setError(`${done.item.word}: ${err instanceof Error ? err.message : err}`);
          setHistory((h) => h.map((entry) =>
            entry.item.id === done.item.id ? { ...entry, ...prev } : entry));
          setTally((t) => ({
            ...t, [prev.verdict]: t[prev.verdict] + 1, [verdict]: t[verdict] - 1,
          }));
        });
      }
      setBack((b) => Math.max(0, b - 1));
    },
    [],
  );

  const judge = useCallback(
    (verdict: ReviewVerdict) => {
      if (backRef.current > 0) {
        // Reject needs a reason first, browsed or live.
        if (verdict === "reject") setPending("reject");
        else rejudge(verdict, null);
        return;
      }
      if (!queueRef.current?.length) return;
      // Reject needs a reason before it can be sent; the other two don't.
      if (verdict === "reject") setPending("reject");
      else submit(verdict, null);
    },
    [submit, rejudge],
  );

  // The reason picker resolves against whichever card is on screen: the
  // browsed history entry, or the live queue head.
  const resolvePending = useCallback(
    (verdict: ReviewVerdict, reason: CardReviewReason) => {
      if (backRef.current > 0) rejudge(verdict, reason);
      else submit(verdict, reason);
    },
    [rejudge, submit],
  );

  // Tags the card just judged. Only offered after "don't know" (reject already
  // carries one, approve may not have one at all): re-posting the same verdict
  // with a reason attaches it without disturbing the queue.
  const tagLast = useCallback((reason: CardReviewReason) => {
    const done = historyRef.current[historyRef.current.length - 1];
    if (!done || done.verdict !== "unsure" || done.reason) return;
    setHistory((h) =>
      h.map((entry) =>
        entry.item.id === done.item.id ? { ...entry, reason } : entry,
      ),
    );
    postCardReview(done.item.id, "unsure", reason).catch((err) => {
      setError(`${done.item.word}: ${err instanceof Error ? err.message : err}`);
      setHistory((h) =>
        h.map((entry) =>
          entry.item.id === done.item.id ? { ...entry, reason: null } : entry,
        ),
      );
    });
  }, []);

  // Client-side rewind: the card returns to the front of the queue and the
  // next verdict overwrites the stored one. (A reject that already retired the
  // card stays retired — undo is about re-judging, not un-hiding.)
  const undo = useCallback(() => {
    const done = historyRef.current[historyRef.current.length - 1];
    if (!done) return;
    backRef.current = 0;
    setBack(0);
    setPending(null);
    seen.current.delete(done.item.id);
    setHistory((h) => h.slice(0, -1));
    setTally((t) => ({ ...t, [done.verdict]: t[done.verdict] - 1 }));
    setRemaining((n) => n + 1);
    setQueue((q) => (q ? [done.item, ...q] : [done.item]));
  }, []);

  const goBack = useCallback(() => {
    setPending(null);
    setBack((b) => Math.min(b + 1, historyRef.current.length));
  }, []);
  const goForward = useCallback(() => {
    setPending(null);
    setBack((b) => Math.max(0, b - 1));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
      if (pending) {
        // The picker owns the keyboard while a reject waits on its reason.
        const reason = REASON_BY_CODE[event.code];
        if (reason) {
          event.preventDefault();
          resolvePending(pending, reason);
        } else if (event.code === "Escape") {
          event.preventDefault();
          setPending(null);
        }
        return;
      }
      const verdict = VERDICT_BY_CODE[event.code];
      if (verdict) {
        event.preventDefault();
        judge(verdict);
      } else if (UNDO_CODES.has(event.code)) {
        event.preventDefault();
        undo();
      } else if (BACK_CODES.has(event.code)) {
        event.preventDefault();
        goBack();
      } else if (FORWARD_CODES.has(event.code)) {
        event.preventDefault();
        goForward();
      } else if (REASON_BY_CODE[event.code] && event.code.startsWith("Key")) {
        // Letter keys with no verdict pending tag the previous "don't know".
        event.preventDefault();
        tagLast(REASON_BY_CODE[event.code]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [judge, undo, goBack, goForward, resolvePending, tagLast, pending]);

  const viewing = back > 0 ? history[history.length - back] ?? null : null;
  const current = viewing?.item ?? queue?.[0] ?? null;

  // Move focus to each new card so screen readers announce it and the panel
  // keeps the keyboard after a click on one of the buttons.
  useEffect(() => {
    if (current) cardRef.current?.focus();
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Warm the next few images so judging doesn't wait on a download.
  useEffect(() => {
    for (const item of (queue ?? []).slice(1, 1 + PREFETCH_AHEAD)) {
      if (!item.image_url) continue;
      const img = new window.Image();
      img.src = adminImageUrl(item.image_url, 320);
    }
  }, [queue]);

  const last = history.length ? history[history.length - 1] : null;
  const canTagLast = last?.verdict === "unsure" && !last.reason;
  const judged = useMemo(
    () => tally.approve + tally.unsure + tally.reject,
    [tally],
  );

  return (
    <>
      <h1>Scene review</h1>
      <p className="admin-intro">
        One generated card at a time, as the app shows it — keyboard only.
        Verdicts save instantly. A <strong>reject</strong> needs a reason tag
        and hides the card everywhere it serves; <strong>don&rsquo;t know</strong>{" "}
        leaves it serving and just takes it off the queue.
      </p>

      <ReviewTabs pair={pair} />

      <div className="admin-toolbar scene-toolbar">
        <select
          className="admin-input"
          aria-label="Language pair"
          value={pair}
          onChange={(event) => setPair(event.target.value)}
        >
          {(pairs ?? []).map((item) => (
            <option key={item.pair} value={item.pair}>
              {languageFlag(item.source_language) ?? ""}{" "}
              {languageName(item.source_language)}
              {" → "}
              {languageFlag(item.target_language) ?? ""}{" "}
              {languageName(item.target_language)}
            </option>
          ))}
        </select>
        <span className="review-tally">
          <span className="ok">✓ {tally.approve}</span>
          <span className="meh">? {tally.unsure}</span>
          <span className="bad">✗ {tally.reject}</span>
          <span className="admin-muted">
            {remaining.toLocaleString("en-US")} left
          </span>
        </span>
      </div>

      {(pairError || error) && <p className="admin-error">{pairError || error}</p>}
      {queue === null && <p className="admin-muted">Loading queue…</p>}
      {queue !== null && !current && (
        <div className="review-done">
          <p>Queue empty — every card on the current scene prompt is reviewed.</p>
          <p className="admin-muted">
            Session: {tally.approve} approved, {tally.unsure} don&rsquo;t know,{" "}
            {tally.reject} rejected.
          </p>
        </div>
      )}

      {current && (
        <div
          className={`scene-card${pending ? " is-pending" : ""}${viewing ? " is-viewing" : ""}`}
          key={current.id}
          ref={cardRef}
          tabIndex={-1}
          aria-label={`Card ${judged + 1} of this session: ${current.word}`}
        >
          {viewing && (
            <div className="review-viewing">
              {back === 1 ? "1 card back" : `${back} cards back`} · you said{" "}
              <strong>{VERDICT_LABEL[viewing.verdict]}</strong>
              {viewing.reason ? ` · ${REASON_META[viewing.reason].label}` : ""} —
              a verdict key changes it, <kbd>→</kbd> steps forward
            </div>
          )}
          <div className="scene-media">
            {current.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={adminImageUrl(current.image_url, 320)}
                alt={`Mnemonic illustration for ${current.word}`}
              />
            ) : (
              <span className="scene-media-empty admin-muted">no image yet</span>
            )}
            {current.keyword && (
              <span className="scene-keyword" dir="auto">
                {current.keyword}
              </span>
            )}
          </div>
          <div className="scene-body">
            <div className="scene-word" dir="auto">
              {current.word}
            </div>
            <p className="scene-mnemonic" dir="auto">
              <MnemonicText text={current.mnemonic} keyword={current.keyword} />
            </p>
            {current.explanation && (
              <p className="scene-explanation" dir="auto">
                {current.explanation}
              </p>
            )}
            <div className="scene-meta admin-muted">
              <span>#{current.id}</span>
              {current.model && <span className="scene-mono">{current.model}</span>}
              {current.prompt_version && (
                <span className="scene-mono">v{current.prompt_version}</span>
              )}
              <span>{current.created_at.slice(0, 10)}</span>
            </div>
          </div>
        </div>
      )}

      {current && (
        <div className="scene-actions">
          <button
            type="button"
            className="scene-btn approve"
            onClick={() => judge("approve")}
            disabled={!!pending}
          >
            <span className="scene-btn-label">Approve</span>
            <span className="scene-btn-keys">
              <kbd>A</kbd> <kbd>⏎</kbd> <kbd>↑</kbd>
            </span>
          </button>
          <button
            type="button"
            className="scene-btn unsure"
            onClick={() => judge("unsure")}
            disabled={!!pending}
          >
            <span className="scene-btn-label">Don&rsquo;t know</span>
            <span className="scene-btn-keys">
              <kbd>S</kbd> <kbd>␣</kbd>
            </span>
          </button>
          <button
            type="button"
            className="scene-btn reject"
            onClick={() => judge("reject")}
            disabled={!!pending}
          >
            <span className="scene-btn-label">Reject</span>
            <span className="scene-btn-keys">
              <kbd>D</kbd> <kbd>⌫</kbd> <kbd>↓</kbd>
            </span>
          </button>
        </div>
      )}

      {pending && (
        <div className="scene-reasons" role="group" aria-label="Reason for rejecting">
          <div className="scene-reasons-head">
            Why? <span className="admin-muted">required — Esc cancels</span>
          </div>
          <div className="scene-reason-chips">
            {CARD_REVIEW_REASONS.map((reason, index) => (
              <button
                key={reason}
                type="button"
                className="scene-chip"
                title={REASON_META[reason].hint}
                onClick={() => resolvePending(pending, reason)}
              >
                <kbd>{index + 1}</kbd>
                <span>{REASON_META[reason].label}</span>
                <kbd className="alt">{REASON_META[reason].key}</kbd>
              </button>
            ))}
          </div>
        </div>
      )}

      {!pending && last && (
        <div className="scene-last admin-muted">
          <span>
            Last: <strong>{last.item.word}</strong> ·{" "}
            {last.verdict === "approve"
              ? "approved"
              : last.verdict === "unsure"
                ? "don't know"
                : "rejected"}
            {last.reason ? ` · ${REASON_META[last.reason].label}` : ""}
          </span>
          {canTagLast && (
            <span className="scene-last-tags">
              tag it:
              {CARD_REVIEW_REASONS.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  className="scene-chip small"
                  title={REASON_META[reason].hint}
                  onClick={() => tagLast(reason)}
                >
                  <kbd>{REASON_META[reason].key}</kbd>
                  <span>{REASON_META[reason].label}</span>
                </button>
              ))}
            </span>
          )}
          <button type="button" className="scene-undo" onClick={undo}>
            <kbd>Z</kbd> undo
          </button>
        </div>
      )}

      <div className="review-hints admin-muted">
        <span>
          <kbd>←</kbd> <kbd>→</kbd> browse judged cards — a verdict key
          re-judges the one shown
        </span>
        <span>
          <kbd>Z</kbd> undo puts the last card back
        </span>
        <span className="review-hints-alt">
          (1 / 2 / 3 judge, 1–5 pick a reason — physical keys, any layout)
        </span>
      </div>
    </>
  );
}
