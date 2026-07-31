"use client";

// Incubator (VocabCards #717/#727, epic #702): the "is the quality flywheel
// alive?" view, in two tabs.
//
// Status — everything on it is one read of GET /admin/flywheel/scoreboard:
// tick heartbeat, review-queue health, verdict throughput, and prompt_ref x
// model performance. Settings — the tick's dials, from the separate
// GET/PUT /admin/flywheel/config (see IncubatorSettings).
//
// Pause/resume is deliberately NOT a web control on either tab. The kill
// switch is a local marker on the Mac (`make flywheel-pause`); this page only
// *shows* the paused state the heartbeat reports.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  fetchFlywheelScoreboard,
  type FlywheelCardPromptGroup,
  type FlywheelCards,
  type FlywheelDay,
  type FlywheelPromptGroup,
  type FlywheelScoreboard,
  type FlywheelTick,
  type FlywheelVerdictStats,
} from "@/lib/admin";
import { languageFlag, languageName } from "@/lib/api";
import { useAdminPair } from "@/lib/useAdminPair";
import AdminTable, { type AdminTableColumn } from "../AdminTable";
import IncubatorSettings from "./IncubatorSettings";
import {
  ISSUES,
  TICK_LABEL,
  absoluteTime,
  cadence,
  integer,
  percent,
  relativeTime,
  tickState,
  type TickState,
} from "./format";

const DAY_WINDOWS = [7, 14, 30, 90];
const DEFAULT_DAYS = 14;
// The event-frequency rule: one poll a minute, and only while the tab is
// actually being looked at. The loop ticks every ~2h — anything tighter is
// noise the server pays for.
const REFRESH_MS = 60_000;
const CLOCK_MS = 30_000;
const EPIC_ISSUE = 702;
const EXPERIMENTS_ISSUE = 709;
const HEARTBEAT_ISSUE = 716;

type PageTab = "status" | "settings";

const PAGE_TABS: { id: PageTab; label: string }[] = [
  { id: "status", label: "Status" },
  { id: "settings", label: "Settings" },
];

function mono(value: string | null): ReactNode {
  return value ? (
    <span className="incubator-mono">{value}</span>
  ) : (
    <span className="admin-muted">—</span>
  );
}

// The verdict columns are identical for keyword and scene groups; only the
// prompt identifier differs (prompt_ref vs the scene prompt_version).
function verdictColumns<Row extends FlywheelVerdictStats>(): AdminTableColumn<Row>[] {
  return [
  {
    key: "approve",
    label: "Approve",
    numeric: true,
    sortValue: (row) => row.approve,
    render: (row) => integer(row.approve),
  },
  {
    key: "unsure",
    label: "Don't know",
    numeric: true,
    sortValue: (row) => row.unsure,
    render: (row) => integer(row.unsure),
  },
  {
    key: "reject",
    label: "Reject",
    numeric: true,
    sortValue: (row) => row.reject,
    render: (row) => integer(row.reject),
  },
  {
    key: "total",
    label: "Verdicts",
    numeric: true,
    sortValue: (row) => row.total,
    render: (row) => integer(row.total),
  },
  {
    key: "approval_rate",
    label: "Approval",
    numeric: true,
    // null sinks to the bottom in AdminTable rather than sorting as zero.
    sortValue: (row) => row.approval_rate,
    render: (row) =>
      row.approval_rate == null ? (
        <span className="admin-muted" title="No verdicts in this group yet">
          —
        </span>
      ) : (
        percent(row.approval_rate)
      ),
  },
  ];
}

const PROMPT_COLUMNS: AdminTableColumn<FlywheelPromptGroup>[] = [
  {
    key: "prompt_ref",
    label: "Prompt",
    sortValue: (row) => row.prompt_ref ?? null,
    render: (row) => mono(row.prompt_ref),
  },
  {
    key: "model",
    label: "Model",
    sortValue: (row) => row.model ?? null,
    render: (row) => mono(row.model),
  },
  ...verdictColumns<FlywheelPromptGroup>(),
];

const CARD_PROMPT_COLUMNS: AdminTableColumn<FlywheelCardPromptGroup>[] = [
  {
    key: "prompt_version",
    label: "Scene prompt",
    sortValue: (row) => row.prompt_version ?? null,
    render: (row) => mono(row.prompt_version),
  },
  {
    key: "model",
    label: "Model",
    sortValue: (row) => row.model ?? null,
    render: (row) => mono(row.model),
  },
  ...verdictColumns<FlywheelCardPromptGroup>(),
];

export default function IncubatorPage() {
  const { pairs, pair, setPair, error: pairError } = useAdminPair();
  const [tab, setTab] = useState<PageTab>("status");
  // Lifted out of the Settings tab so the Status auto-refresh can stand down
  // while a form is dirty — a reload mid-edit would be the one way to lose
  // typed values.
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [everVisitedSettings, setEverVisitedSettings] = useState(false);
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [board, setBoard] = useState<FlywheelScoreboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    if (!pair) return;
    setLoading(true);
    try {
      const fresh = await fetchFlywheelScoreboard(pair, days);
      setBoard(fresh);
      setError(null);
      setFetchedAt(Date.now());
      setNow(Date.now());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }, [pair, days]);

  useEffect(() => {
    setBoard(null);
    void load();
  }, [load]);

  // The view is a deep link (?tab=settings). Read after mount, like the pair:
  // this page is prerendered, so reading location during render would
  // hydrate-mismatch.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("tab") === "settings")
      setTab("settings");
  }, []);

  const settingsVisited = tab === "settings" || everVisitedSettings;

  const selectTab = useCallback((next: PageTab) => {
    setTab(next);
    if (next === "settings") setEverVisitedSettings(true);
    const url = new URL(window.location.href);
    if (next === "status") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    // replaceState, not push: switching views isn't a navigation to go back
    // through, and the ?pair= deep link rides along untouched.
    window.history.replaceState(null, "", url);
  }, []);

  // Auto-refresh while visible. The interval keeps running when the tab is
  // hidden but skips the fetch; coming back refreshes immediately, so a tab
  // left open overnight isn't showing last night's numbers. An unsaved edit on
  // the Settings tab holds every refresh, including the one on re-focus.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible" && !settingsDirty) void load();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load, settingsDirty]);

  // Relative timestamps ("12 min ago") need their own slow clock.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  const keywords = board?.keywords ?? null;
  const tick = board?.tick ?? null;
  const state = tickState(tick);
  const cards = board?.cards ?? null;
  const throughput = useMemo(() => keywords?.throughput ?? [], [keywords]);
  const today = throughput.length ? throughput[throughput.length - 1] : null;

  return (
    <>
      <h1>Incubator</h1>
      <p className="admin-intro">
        The quality flywheel: a small tick every couple of hours tops up the
        review queue and advances experiments, and your verdicts are the ground
        truth it learns from. Pausing lives on the Mac (
        <code>make flywheel-pause</code>) — this page is the readout, and{" "}
        <strong>Settings</strong> holds the dials the tick reads.
      </p>

      <nav className="setting-tabs" aria-label="Incubator views">
        {PAGE_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`setting-tab${item.id === tab ? " active" : ""}`}
            aria-current={item.id === tab ? "page" : undefined}
            onClick={() => selectTab(item.id)}
          >
            {item.label}
            {item.id === "settings" && settingsDirty && (
              <span className="setting-tab-dot" aria-label="unsaved changes" />
            )}
          </button>
        ))}
      </nav>

      {/* Mounted on first visit and kept mounted, hidden: a half-finished edit
          must survive a look at the Status tab, and the config GET shouldn't
          be paid for by visitors who never open Settings. */}
      {settingsVisited && (
        <div hidden={tab !== "settings"}>
          <IncubatorSettings
            pairs={pairs}
            tick={tick}
            state={state}
            now={now}
            onDirtyChange={setSettingsDirty}
          />
        </div>
      )}

      {/* Status: the dashboard exactly as it was, down to its indentation —
          the tab only gates it, so the diff stays reviewable and every deep
          link out of it (?pair=, the review queues) still lands where it did. */}
      {tab === "status" && (
      <>
      <div className="incubator-toolbar">
        <select
          className="admin-input"
          aria-label="Language pair"
          value={pair}
          onChange={(event) => setPair(event.target.value)}
        >
          {(pairs ?? []).map((item) => (
            <option key={item.pair} value={item.pair}>
              {languageFlag(item.source_language) ?? ""}{" "}
              {languageName(item.source_language)} {" → "}
              {languageFlag(item.target_language) ?? ""}{" "}
              {languageName(item.target_language)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="admin-btn"
          onClick={() => void load()}
          disabled={loading || !pair}
        >
          {loading ? "Refreshing…" : "Refresh"}
        </button>
        <span className="admin-muted incubator-freshness">
          {fetchedAt
            ? `updated ${relativeTime(new Date(fetchedAt).toISOString(), now)} · auto every 60s`
            : "auto-refreshes every 60s"}
        </span>
      </div>

      {(pairError || error) && <p className="admin-error">{pairError || error}</p>}
      {!board && !error && <p className="admin-muted">Loading scoreboard…</p>}

      {board && (
        <>
          <TickPanel tick={tick} state={state} now={now} />

          <section className={`admin-pane incubator-panel${keywords ? "" : " is-empty"}`}>
            <h2>Keyword queue</h2>
            <div className="incubator-tiles">
              <Tile
                label="Review queue"
                value={integer(keywords?.queue_depth)}
                note="candidates waiting"
              />
              <Tile
                label="Verdicts"
                value={integer(keywords?.totals.total)}
                note="all time, this pair"
              />
              <Tile
                label="Approval rate"
                value={percent(keywords?.totals.approval_rate)}
                note="approve ÷ all verdicts"
              />
              <Tile
                label="Verdicts today"
                value={integer(today?.total)}
                note={today ? today.date : "no data"}
              />
            </div>
            <Link
              className="admin-btn primary incubator-review-link"
              href={`/admin/keywords/review?pair=${encodeURIComponent(pair)}`}
            >
              Review now →
            </Link>
          </section>

          <ScenePanel cards={cards} pair={pair} />

          <ThroughputPanel days={days} onDays={setDays} rows={throughput} />

          <section className="admin-pane incubator-panel">
            <h2>Keyword prompt performance</h2>
            <p className="admin-pane-hint">
              Approval rate per <code>prompt_ref</code>{" × "}model, over every
              verdict recorded for this pair. A group with no verdicts shows
              &ldquo;—&rdquo;, never 0% — unknown is not a plateau.
            </p>
            <AdminTable
              columns={PROMPT_COLUMNS}
              rows={keywords?.by_prompt ?? []}
              rowKey={(row) => `${row.prompt_ref ?? "—"}::${row.model ?? "—"}`}
              storageKey="admin.incubator.prompts.v1"
              defaultSort={{ key: "total", direction: "desc" }}
              tools={
                <span className="admin-muted">
                  {(keywords?.by_prompt.length ?? 0).toLocaleString("en-US")} groups
                </span>
              }
              empty={
                <p className="admin-muted">
                  No reviewed keywords for this pair yet — verdicts from the
                  review queue land here.
                </p>
              }
            />
          </section>

          <div className="incubator-coming">
            <ComingCard
              title="Experiments"
              issue={EXPERIMENTS_ISSUE}
              body="The incubator register — hypothesis, variant, probe set, metric, increments done — arrives with the experiment protocol. Until then the loop only runs the exploit half: top up the queue, ingest verdicts."
            />
          </div>
        </>
      )}
      </>
      )}
    </>
  );
}

function Tile({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: string;
}) {
  return (
    <div className="incubator-tile">
      <div className="incubator-tile-label">{label}</div>
      <div className="incubator-tile-value">{value}</div>
      {note && <div className="incubator-tile-note">{note}</div>}
    </div>
  );
}

// Scene verdicts (VocabCards #706/#707): the same scoreboard section the
// keyword panel shows, over generated cards, with the way into their queue.
function ScenePanel({
  cards,
  pair,
}: {
  cards: FlywheelCards | null;
  pair: string;
}) {
  const throughput = cards?.throughput ?? [];
  const today = throughput.length ? throughput[throughput.length - 1] : null;
  return (
    <section className={`admin-pane incubator-panel${cards ? "" : " is-empty"}`}>
      <h2>Scene queue</h2>
      <p className="admin-pane-hint">
        Generated cards on the current scene prompt, unreviewed. A reject also
        retires the card, so these verdicts move the corpus, not just the
        scoreboard.
      </p>
      {cards ? (
        <>
          <div className="incubator-tiles">
            <Tile
              label="Review queue"
              value={integer(cards.queue_depth)}
              note="cards waiting"
            />
            <Tile
              label="Verdicts"
              value={integer(cards.totals.total)}
              note="all time, this pair"
            />
            <Tile
              label="Approval rate"
              value={percent(cards.totals.approval_rate)}
              note="approve ÷ all verdicts"
            />
            <Tile
              label="Verdicts today"
              value={integer(today?.total)}
              note={today ? today.date : "no data"}
            />
          </div>
          <Link
            className="admin-btn primary incubator-review-link"
            href={`/admin/scenes/review?pair=${encodeURIComponent(pair)}`}
          >
            Review scenes →
          </Link>
          <details className="incubator-chart-table">
            <summary>Scene prompt performance</summary>
            <AdminTable
              columns={CARD_PROMPT_COLUMNS}
              rows={cards.by_prompt}
              rowKey={(row) => `${row.prompt_version ?? "—"}::${row.model ?? "—"}`}
              storageKey="admin.incubator.card-prompts.v1"
              defaultSort={{ key: "total", direction: "desc" }}
              tools={
                <span className="admin-muted">
                  {cards.by_prompt.length.toLocaleString("en-US")} groups
                </span>
              }
              empty={
                <p className="admin-muted">
                  No reviewed cards for this pair yet — verdicts from the scene
                  queue land here.
                </p>
              }
            />
          </details>
        </>
      ) : (
        <p className="admin-muted">
          The server didn&rsquo;t return a scenes section — an older deploy.
        </p>
      )}
    </section>
  );
}

function TickPanel({
  tick,
  state,
  now,
}: {
  tick: FlywheelTick | null;
  state: TickState;
  now: number;
}) {
  const period = cadence(tick?.period);
  const digest = tick?.digest_issue ?? null;
  return (
    <section className={`admin-pane incubator-tick state-${state}`}>
      <div className="incubator-tick-head">
        <span className={`incubator-pill state-${state}`}>
          <span aria-hidden="true" className="incubator-pill-dot" />
          {TICK_LABEL[state]}
        </span>
        <div className="incubator-tick-when">
          {state === "none" ? (
            <>
              <strong>The tick hasn&rsquo;t reported yet.</strong>
              <span className="admin-muted">
                The heartbeat ships with VocabCards#{HEARTBEAT_ISSUE}; everything
                below is live from the scoreboard regardless.
              </span>
            </>
          ) : (
            <>
              <strong>Last tick {relativeTime(tick?.ts, now)}</strong>
              <span className="admin-muted">
                {absoluteTime(tick?.ts)}
                {period ? ` · every ~${period}` : ""}
              </span>
            </>
          )}
        </div>
        <div className="incubator-tick-links">
          {digest != null && (
            <a href={`${ISSUES}/${digest}`} target="_blank" rel="noreferrer">
              Digest #{digest} ↗
            </a>
          )}
          <a href={`${ISSUES}/${EPIC_ISSUE}`} target="_blank" rel="noreferrer">
            Epic #{EPIC_ISSUE} ↗
          </a>
        </div>
      </div>

      {state === "paused" && (
        <p className="incubator-tick-alert">
          Ticks are paused — the loop is standing still until{" "}
          <code>make flywheel-resume</code> runs on the Mac.
        </p>
      )}
      {state === "stale" && (
        <p className="incubator-tick-alert">
          No tick within the expected window. A sleeping Mac skips ticks and
          rolls forward; if it stays stale, check the runner.
        </p>
      )}
      {state === "error" && (
        <p className="incubator-tick-alert">
          The last tick ended in an error — see the digest thread for what it was
          doing.
        </p>
      )}
      {state === "locked" && (
        <p className="incubator-tick-alert">
          A tick is holding the lock. Locks older than three hours are reclaimed
          automatically.
        </p>
      )}

      {tick && state !== "none" && (
        <div className="incubator-tick-metrics">
          <span>
            <strong>{integer(tick.queue_depth)}</strong> queue at tick
          </span>
          <span>
            <strong>{integer(tick.verdicts_since_last)}</strong> verdicts since
            last
          </span>
          <span>
            <strong>{integer(tick.generated)}</strong> generated
          </span>
        </div>
      )}
      {tick?.note && <p className="incubator-tick-note">{tick.note}</p>}
    </section>
  );
}

// Stacked bars, one column per day, zero days included: the server emits every
// day in the window so an idle day reads as idle rather than as missing data.
function ThroughputPanel({
  days,
  onDays,
  rows,
}: {
  days: number;
  onDays: (days: number) => void;
  rows: FlywheelDay[];
}) {
  const max = rows.reduce((peak, row) => Math.max(peak, row.total), 0);
  // Label every nth day so 90-day windows don't collide; the last day always
  // gets one.
  const step = Math.max(1, Math.ceil(rows.length / 8));
  const total = rows.reduce((sum, row) => sum + row.total, 0);

  return (
    <section className="admin-pane incubator-panel">
      <div className="incubator-chart-head">
        <h2>Keyword throughput</h2>
        <div className="incubator-range" role="group" aria-label="Window in days">
          {DAY_WINDOWS.map((option) => (
            <button
              key={option}
              type="button"
              className={option === days ? "active" : ""}
              aria-pressed={option === days}
              onClick={() => onDays(option)}
            >
              {option}d
            </button>
          ))}
        </div>
      </div>
      <div className="incubator-legend">
        <span className="approve">Approve</span>
        <span className="unsure">Don&rsquo;t know</span>
        <span className="reject">Reject</span>
        <span className="admin-muted">
          {total.toLocaleString("en-US")} verdicts over {days} days · peak{" "}
          {max.toLocaleString("en-US")}/day
        </span>
      </div>

      {max === 0 ? (
        <p className="admin-muted">
          No verdicts in this window. Reviewing candidates is what moves the
          loop.
        </p>
      ) : (
        <div
          className="incubator-chart"
          role="img"
          aria-label={`Verdicts per day over the last ${days} days: ${total} in total, peaking at ${max} in a day.`}
        >
          {rows.map((row, index) => {
            const labelled = index % step === 0 || index === rows.length - 1;
            const top =
              row.reject > 0 ? "reject" : row.unsure > 0 ? "unsure" : "approve";
            return (
              <div className="incubator-chart-col" key={row.date}>
                <div className="incubator-chart-stack">
                  {row.total === 0 ? (
                    <span className="incubator-chart-zero" />
                  ) : (
                    (["approve", "unsure", "reject"] as const).map((kind) =>
                      row[kind] > 0 ? (
                        <span
                          key={kind}
                          className={`incubator-chart-seg ${kind}${top === kind ? " top" : ""}`}
                          style={{ height: `${(row[kind] / max) * 100}%` }}
                        />
                      ) : null,
                    )
                  )}
                </div>
                <span className="incubator-chart-tip" role="presentation">
                  <strong>{row.date}</strong>
                  {row.total === 0
                    ? " · no verdicts"
                    : ` · ${row.approve} / ${row.unsure} / ${row.reject} · ${percent(row.approval_rate)}`}
                </span>
                <span className="incubator-chart-label">
                  {labelled ? row.date.slice(5) : ""}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <details className="incubator-chart-table">
        <summary>Show as table</summary>
        <div className="lab-table-scroll">
          <table className="lab-table">
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col" className="num">
                  Approve
                </th>
                <th scope="col" className="num">
                  Don&rsquo;t know
                </th>
                <th scope="col" className="num">
                  Reject
                </th>
                <th scope="col" className="num">
                  Total
                </th>
                <th scope="col" className="num">
                  Approval
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.date}>
                  <td>{row.date}</td>
                  <td className="num">{row.approve}</td>
                  <td className="num">{row.unsure}</td>
                  <td className="num">{row.reject}</td>
                  <td className="num">{row.total}</td>
                  <td className="num">{percent(row.approval_rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function ComingCard({
  title,
  issue,
  body,
}: {
  title: string;
  issue: number;
  body: string;
}) {
  return (
    <section className="admin-pane incubator-coming-card">
      <div className="incubator-coming-head">
        <h2>{title}</h2>
        <span className="incubator-badge">Coming</span>
      </div>
      <p className="admin-muted">{body}</p>
      <p className="incubator-coming-links">
        <a href={`${ISSUES}/${issue}`} target="_blank" rel="noreferrer">
          VocabCards#{issue} ↗
        </a>
      </p>
    </section>
  );
}
