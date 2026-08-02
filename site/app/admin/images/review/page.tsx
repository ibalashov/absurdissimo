"use client";

// Image review queue (VocabCards #740, server #739). The third review surface,
// and the only bulk one: scenes are judged one at a time because the verdict
// needs a reason tag, but a bad *image* is obvious at a glance — so this is a
// wall of full cards (image + word + keyword + scene) where the admin clicks
// the bad ones and settles the whole screen in a single POST.
//
// The verdict is stored per image digest server-side, so a regenerated card
// re-enters the queue by itself: regenerating tiles stay on screen with a
// spinner, swap in the fresh image when it's ready, and wait to be judged
// again. Approved tiles leave optimistically; the screen refills itself once
// nothing is left on it.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  IMAGE_POLL_MS,
  adminImageReviewQueue,
  adminImageUrl,
  pollAdminCardImage,
  postAdminImageReview,
  type AdminCard,
  type ImageReviewQueueItem,
} from "@/lib/admin";
import { languageFlag, languageName } from "@/lib/api";
import { useAdminPair } from "@/lib/useAdminPair";
import CardImage from "@/components/CardImage";
import MnemonicText from "@/components/MnemonicText";
import ReviewTabs from "../../ReviewTabs";
import "./image-review.css";

// One screenful. 24 × 320px thumbnails is what the gallery already pulls
// comfortably; the whole batch is settled in one click, so a bigger screen
// only makes the decision slower.
const BATCH = 24;

interface Tile extends ImageReviewQueueItem {
  regenerating?: boolean;
  note?: string | null;
}

// Net-downvoted cards are never served (the serve path requires score ≥ 0), so
// their image is unused: shown grayscale and kept out of the regenerate
// selection — no render is ever spent on it (VocabCards #745). It still gets
// approved with the rest of the screen so it leaves the queue.
const unserved = (tile: Tile) => tile.vote_score < 0;

export default function ImageReviewPage() {
  const { pairs, pair, setPair, error: pairError } = useAdminPair();
  const [tiles, setTiles] = useState<Tile[] | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tally, setTally] = useState({ approved: 0, regenerated: 0 });
  // Bumped on pair change and unmount so in-flight loads and polls drop their
  // results instead of writing into the next screen.
  const run = useRef(0);

  const load = useCallback(async () => {
    if (!pair) return;
    const token = run.current;
    try {
      const data = await adminImageReviewQueue(pair, BATCH);
      if (run.current !== token) return;
      setTiles(data.items);
      setRemaining(data.remaining);
      setSelected(new Set());
      setExpanded(new Set());
      setError(null);
    } catch (reason) {
      if (run.current !== token) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [pair]);

  useEffect(() => {
    run.current += 1;
    setTiles(null);
    setSelected(new Set());
    setExpanded(new Set());
    setTally({ approved: 0, regenerated: 0 });
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair]);

  useEffect(() => () => void (run.current += 1), []);

  const toggle = useCallback((id: number) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleExpanded = useCallback((id: number) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Watches one regenerating card until its new image lands, then swaps it in
  // still unselected so it can be judged again. A first poll would race the
  // background task that flips the slot to 'pending', so wait one interval —
  // the same digest coming back after that really is an unchanged image.
  const watch = useCallback(async (id: number, previousImageId: string | null) => {
    const token = run.current;
    const stale = () => run.current !== token;
    const apply = (card: AdminCard) => {
      if (card.image_status === "pending" || card.image_id === previousImageId) return;
      setTiles((current) =>
        (current ?? []).map((tile) =>
          tile.id === id
            ? {
                ...tile,
                image_id: card.image_id ?? null,
                image_url: card.image_url ?? null,
                image_status: card.image_status ?? "none",
              }
            : tile,
        ),
      );
    };
    try {
      await new Promise((resolve) => setTimeout(resolve, IMAGE_POLL_MS));
      if (stale()) return;
      const fresh = await pollAdminCardImage(id, apply, stale);
      if (stale() || !fresh) return;
      const unchanged = fresh.image_id === previousImageId;
      setTiles((current) =>
        (current ?? []).map((tile) =>
          tile.id === id
            ? {
                ...tile,
                regenerating: false,
                note: unchanged ? "Image unchanged — try again." : null,
              }
            : tile,
        ),
      );
    } catch (reason) {
      if (stale()) return;
      const message =
        reason instanceof Error ? reason.message : "Something went wrong.";
      setTiles((current) =>
        (current ?? []).map((tile) =>
          tile.id === id ? { ...tile, regenerating: false, note: message } : tile,
        ),
      );
    }
  }, []);

  // The one action: everything selected is regenerated, everything else on the
  // screen is approved, in a single request.
  const settle = useCallback(async () => {
    const screen = tiles ?? [];
    const regenerate = screen
      .filter((tile) => selected.has(tile.id) && !tile.regenerating && !unserved(tile))
      .map((tile) => tile.id);
    const approve = screen
      .filter((tile) => !selected.has(tile.id) && !tile.regenerating)
      .map((tile) => tile.id);
    if (!regenerate.length && !approve.length) return;

    const previousImageIds = new Map(
      screen.map((tile) => [tile.id, tile.image_id ?? null]),
    );
    const rollback = { tiles: screen, selected, remaining };
    const regenerateSet = new Set(regenerate);
    const approveSet = new Set(approve);

    setSubmitting(true);
    setError(null);
    // Approved tiles leave; regenerating ones stay with a spinner. Only the
    // approvals shrink the queue — a rejected digest is replaced by a fresh
    // one that is unreviewed again.
    const kept = screen
      .filter((tile) => !approveSet.has(tile.id))
      .map((tile) =>
        regenerateSet.has(tile.id)
          ? { ...tile, regenerating: true, note: null }
          : tile,
      );
    setTiles(kept);
    setSelected(new Set());
    setRemaining((n) => Math.max(0, n - approve.length));
    setTally((t) => ({
      approved: t.approved + approve.length,
      regenerated: t.regenerated + regenerate.length,
    }));

    try {
      await postAdminImageReview({ approve, regenerate });
      for (const id of regenerate) {
        void watch(id, previousImageIds.get(id) ?? null);
      }
      // Nothing left to judge on this screen — pull the next batch.
      if (!kept.length) void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setTiles(rollback.tiles);
      setSelected(rollback.selected);
      setRemaining(rollback.remaining);
      setTally((t) => ({
        approved: t.approved - approve.length,
        regenerated: t.regenerated - regenerate.length,
      }));
    } finally {
      setSubmitting(false);
    }
  }, [tiles, selected, remaining, watch, load]);

  const screen = tiles ?? [];
  const actionable = screen.filter((tile) => !tile.regenerating);
  // Only served cards can be marked for regeneration; unserved ones are
  // approve-only passengers.
  const selectable = actionable.filter((tile) => !unserved(tile));
  const selectedCount = selectable.filter((tile) => selected.has(tile.id)).length;
  const approveCount = actionable.length - selectedCount;

  const actionLabel =
    selectedCount === 0
      ? `Approve all ${approveCount}`
      : approveCount === 0
        ? `Regenerate ${selectedCount} selected`
        : `Regenerate ${selectedCount} selected · approve the rest`;

  return (
    <>
      <h1>Image review</h1>
      <p className="admin-intro">
        A screenful of cards whose images haven&rsquo;t been vetted. Click every
        tile whose <strong>image</strong> is bad, then settle the screen in one
        click: the selected ones are regenerated in place, the rest are approved
        and leave. Regenerating tiles come back with a fresh image for another
        look. Grayscale tiles are net-downvoted — those cards are never served,
        so their images can&rsquo;t be selected for regeneration and just leave
        with the approvals.
      </p>

      <ReviewTabs pair={pair} />

      <div className="admin-toolbar imgrev-toolbar">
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
        <button
          className="admin-btn"
          type="button"
          onClick={() => setSelected(new Set(selectable.map((tile) => tile.id)))}
          disabled={!selectable.length || selectedCount === selectable.length}
        >
          Select all
        </button>
        <button
          className="admin-btn"
          type="button"
          onClick={() => setSelected(new Set())}
          disabled={!selectedCount}
        >
          Clear
        </button>
        <button
          className="admin-btn primary"
          type="button"
          onClick={() => void settle()}
          disabled={submitting || !actionable.length}
        >
          {submitting ? "Saving…" : actionLabel}
        </button>
        <span className="review-tally">
          <span className="ok">✓ {tally.approved}</span>
          <span className="bad">↻ {tally.regenerated}</span>
          <span className="admin-muted">
            {remaining.toLocaleString("en-US")} left
          </span>
        </span>
      </div>

      {(pairError || error) && <p className="admin-error">{pairError || error}</p>}
      {tiles === null && <p className="admin-muted">Loading queue…</p>}
      {tiles !== null && screen.length === 0 && (
        <div className="review-done">
          <p>
            {remaining === 0
              ? "Queue empty — every image on this pair has been reviewed."
              : "Loading the next batch…"}
          </p>
          <p className="admin-muted">
            Session: {tally.approved} approved, {tally.regenerated} regenerated.
          </p>
        </div>
      )}

      {screen.length > 0 && (
        <div className="imgrev-grid">
          {screen.map((tile) => {
            const isSelected = selected.has(tile.id);
            const isExpanded = expanded.has(tile.id);
            const isUnserved = unserved(tile);
            const locked = tile.regenerating || isUnserved;
            return (
              <div
                key={tile.id}
                role="checkbox"
                aria-checked={isSelected}
                aria-disabled={locked || undefined}
                aria-label={`${tile.display_word} — mark image as bad`}
                tabIndex={0}
                title={
                  isUnserved
                    ? "Net-downvoted — this card is never served, so its image won't be regenerated."
                    : undefined
                }
                className={`imgrev-tile${isSelected ? " selected" : ""}${
                  tile.regenerating ? " regenerating" : ""
                }${isUnserved ? " unserved" : ""}`}
                onClick={() => !locked && toggle(tile.id)}
                onKeyDown={(event) => {
                  if (event.key !== " " && event.key !== "Enter") return;
                  event.preventDefault();
                  if (!locked) toggle(tile.id);
                }}
              >
                {/* Fixed media box: a 404'd image (CardImage renders null)
                    must not collapse the tile and reflow the grid (#468). */}
                <div className="imgrev-media">
                  {tile.image_url && tile.image_status === "ready" ? (
                    <CardImage
                      className="imgrev-image"
                      src={adminImageUrl(tile.image_url, 320)}
                      alt={`Mnemonic illustration for ${tile.display_word}`}
                    />
                  ) : (
                    <div className="imgrev-placeholder">{tile.image_status}</div>
                  )}
                  {tile.regenerating && (
                    <div className="imgrev-spinner" role="status">
                      <span className="imgrev-spinner-dot" aria-hidden="true" />
                      regenerating…
                    </div>
                  )}
                  {isSelected && !tile.regenerating && (
                    <span className="imgrev-badge">✗ bad</span>
                  )}
                  {(tile.upvotes > 0 || tile.downvotes > 0) && (
                    <span
                      className={`imgrev-votes${isUnserved ? " negative" : ""}`}
                      aria-label={`${tile.upvotes} upvotes, ${tile.downvotes} downvotes`}
                    >
                      ▲{tile.upvotes} ▼{tile.downvotes}
                    </span>
                  )}
                </div>
                <div className="imgrev-body">
                  <strong className="imgrev-word" dir="auto">
                    {tile.display_word}
                  </strong>
                  {tile.keyword && (
                    <span className="imgrev-keyword" dir="auto">
                      {tile.keyword}
                    </span>
                  )}
                  <p
                    className={`imgrev-mnemonic${isExpanded ? " expanded" : ""}`}
                    dir="auto"
                  >
                    <MnemonicText text={tile.mnemonic} keyword={tile.keyword} />
                  </p>
                  <button
                    type="button"
                    className="imgrev-more"
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleExpanded(tile.id);
                    }}
                  >
                    {isExpanded ? "less" : "more"}
                  </button>
                  {tile.note && <span className="admin-error">{tile.note}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
