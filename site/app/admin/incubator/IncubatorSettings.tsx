"use client";

// Incubator → Settings (VocabCards #727, epic #702): the flywheel's dials,
// read and written through GET/PUT /admin/flywheel/config (#726). Until that
// endpoint existed these lived only in config.json on the Mac — invisible from
// anywhere else.
//
// Conventions are the generation Settings page's, deliberately: effective
// value in the field, compile-time default beside it, an Overridden/Default
// badge, and a reset that clears the override. The one difference is how a
// reset is sent — this endpoint clears an override on an explicit null, so a
// reset is queued as null rather than inferred from "value equals default".
//
// Save PUTs only dirty fields. Range hints match the server's validation, and
// a 422 is mapped back onto the field that caused it (flywheelFieldErrors).
//
// Read-only here on purpose: the pause switch is a marker on the Mac
// (`make flywheel-pause`) and the digest issue is tick-owned status.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  FLYWHEEL_CONFIG_FIELDS,
  fetchFlywheelConfig,
  flywheelFieldErrors,
  updateFlywheelConfig,
  type FlywheelConfigField,
  type FlywheelConfigPatch,
  type FlywheelConfigResponse,
  type FlywheelTick,
} from "@/lib/admin";
import { languageFlag, languageName, type PairSummary } from "@/lib/api";
import {
  ISSUES,
  TICK_LABEL,
  absoluteTime,
  cadence,
  integer,
  relativeTime,
  type TickState,
} from "./format";

type NumericField = Exclude<FlywheelConfigField, "pair">;

interface Dial {
  field: NumericField;
  label: string;
  min: number;
  max: number;
  // One line: what the dial controls and where it bites.
  hint: ReactNode;
}

// Ranges mirror the server's validation exactly — a client-side hint that
// disagreed with the server would be worse than none.
const DIALS: Dial[] = [
  {
    field: "daily_target",
    label: "Daily verdict target",
    min: 1,
    max: 500,
    hint: (
      <>
        Verdicts a day the loop aims for — the digest measures each day against
        this number, and the tick sizes its top-ups to keep it reachable.
      </>
    ),
  },
  {
    field: "queue_floor",
    label: "Queue floor",
    min: 0,
    max: 10000,
    hint: <>Tick tops up the review queue below this depth.</>,
  },
  {
    field: "topup_words",
    label: "Top-up words",
    min: 1,
    max: 50,
    hint: (
      <>
        Words a single top-up pulls off the seed pool when the queue is under
        the floor — the size of one refill, not a daily total.
      </>
    ),
  },
  {
    field: "max_generations",
    label: "Max generations per tick",
    min: 1,
    max: 50,
    hint: (
      <>
        Ceiling on generation calls one tick may spend, whatever the floor
        asks for — the per-tick brake on generation cost.
      </>
    ),
  },
  {
    field: "max_judgements",
    label: "Max judgements per tick",
    min: 1,
    max: 100,
    hint: (
      <>
        Ceiling on judge calls one tick may run — the other half of the
        per-tick cost brake.
      </>
    ),
  },
  {
    field: "tick_period_seconds",
    label: "Tick period",
    min: 600,
    max: 86400,
    hint: (
      <>
        Heartbeat staleness window = 3&times; this — the actual schedule
        cadence is set on the Mac.
      </>
    ),
  },
];

// Form state is strings, including the numbers: a half-typed or cleared field
// has to survive as itself rather than snapping back to 0.
type FormState = Record<FlywheelConfigField, string>;

function toForm(config: FlywheelConfigResponse["effective"]): FormState {
  return {
    pair: config.pair,
    daily_target: String(config.daily_target),
    queue_floor: String(config.queue_floor),
    topup_words: String(config.topup_words),
    max_generations: String(config.max_generations),
    max_judgements: String(config.max_judgements),
    tick_period_seconds: String(config.tick_period_seconds),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

function clientError(dial: Dial, raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "Required.";
  if (!/^-?\d+$/.test(trimmed)) return "Whole numbers only.";
  const value = Number(trimmed);
  if (value < dial.min || value > dial.max)
    return `Must be between ${dial.min.toLocaleString("en-US")} and ${dial.max.toLocaleString("en-US")}.`;
  return null;
}

// "7200" → "every 2h, stale after 6h": the number the admin types is seconds,
// but what it means is a cadence.
function periodSummary(raw: string): string | null {
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const window = cadence(seconds * 3);
  return `every ~${cadence(seconds)} · heartbeat goes stale after ${window}`;
}

export default function IncubatorSettings({
  pairs,
  tick,
  state,
  now,
  onDirtyChange,
}: {
  pairs: PairSummary[] | null;
  tick: FlywheelTick | null;
  state: TickState;
  now: number;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [data, setData] = useState<FlywheelConfigResponse | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  // Fields explicitly reset but not yet saved: their PUT value is null (clear
  // the override), which is not the same as sending the default value.
  const [resets, setResets] = useState<FlywheelConfigField[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<FlywheelConfigField, string>>
  >({});
  const [notice, setNotice] = useState<string | null>(null);

  const adopt = useCallback((fresh: FlywheelConfigResponse) => {
    setData(fresh);
    setForm(toForm(fresh.effective));
    setResets([]);
    setFieldErrors({});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      adopt(await fetchFlywheelConfig());
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [adopt]);

  useEffect(() => {
    void load();
  }, [load]);

  // Only what changed: untouched dials keep whatever the server has, and a
  // queued reset goes as an explicit null.
  const patch = useMemo<FlywheelConfigPatch>(() => {
    if (!data || !form) return {};
    const out: FlywheelConfigPatch = {};
    for (const field of FLYWHEEL_CONFIG_FIELDS) {
      if (resets.includes(field)) {
        if (data.overridden.includes(field)) out[field] = null;
        continue;
      }
      const raw = form[field].trim();
      if (raw === String(data.effective[field])) continue;
      if (field === "pair") out.pair = raw;
      else if (/^-?\d+$/.test(raw)) out[field] = Number(raw);
      // A non-numeric draft is a client error; it never reaches the patch.
    }
    return out;
  }, [data, form, resets]);

  const dirtyFields = Object.keys(patch) as FlywheelConfigField[];
  const clientErrors = useMemo<Partial<Record<FlywheelConfigField, string>>>(() => {
    if (!form) return {};
    const out: Partial<Record<FlywheelConfigField, string>> = {};
    for (const dial of DIALS) {
      const message = clientError(dial, form[dial.field]);
      if (message) out[dial.field] = message;
    }
    if (!form.pair.trim()) out.pair = "Required.";
    return out;
  }, [form]);

  const blocked = Object.keys(clientErrors).length > 0;
  // A field with a client error is also a change the admin means to make, so
  // "dirty" covers it even though it can't reach the patch.
  const dirty = dirtyFields.length > 0 || blocked;

  useEffect(() => {
    onDirtyChange(dirty);
    // Unmounting drops the edits with the state, so it also drops the hold on
    // the Status tab's auto-refresh.
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const set = (field: FlywheelConfigField, value: string) => {
    setForm((cur) => (cur ? { ...cur, [field]: value } : cur));
    // Typing into a field takes it back out of the reset queue and clears the
    // server's complaint about it — that verdict is about the old value.
    setResets((cur) => cur.filter((item) => item !== field));
    setFieldErrors((cur) => {
      if (!(field in cur)) return cur;
      const next = { ...cur };
      delete next[field];
      return next;
    });
    // The failed save's summary described the values that were sent; editing
    // any of them makes it stale, so it goes with the field-level messages.
    setSaveError(null);
    setNotice(null);
  };

  const reset = (field: FlywheelConfigField) => {
    if (!data) return;
    setForm((cur) =>
      cur ? { ...cur, [field]: String(data.defaults[field]) } : cur,
    );
    setResets((cur) => (cur.includes(field) ? cur : [...cur, field]));
    setFieldErrors((cur) => {
      if (!(field in cur)) return cur;
      const next = { ...cur };
      delete next[field];
      return next;
    });
    // The failed save's summary described the values that were sent; editing
    // any of them makes it stale, so it goes with the field-level messages.
    setSaveError(null);
    setNotice(null);
  };

  async function save() {
    if (!dirty || blocked || dirtyFields.length === 0) return;
    setSaving(true);
    setSaveError(null);
    setFieldErrors({});
    setNotice(null);
    const count = dirtyFields.length;
    try {
      // Optimistic: the form already shows the new values and keeps showing
      // them; the response replaces them with the server's truth (which is
      // where a cleared override reverts to its default).
      adopt(await updateFlywheelConfig(patch));
      setNotice(
        `Saved ${count} change${count === 1 ? "" : "s"} — the next tick reads them.`,
      );
    } catch (err) {
      setSaveError(errorMessage(err));
      setFieldErrors(flywheelFieldErrors(err));
    } finally {
      setSaving(false);
    }
  }

  if (loadError)
    return (
      <section className="admin-pane">
        <p className="admin-error">{loadError}</p>
        <p className="admin-muted">
          The dials live in the settings KV behind{" "}
          <code>/admin/flywheel/config</code> (VocabCards#726). An older server
          deploy doesn&rsquo;t serve it yet.
        </p>
        <button type="button" className="admin-btn" onClick={() => void load()}>
          Try again
        </button>
      </section>
    );

  if (!data || !form)
    return (
      <section className="admin-pane">
        <p className="admin-muted">
          {loading ? "Loading flywheel config…" : "No config."}
        </p>
      </section>
    );

  const fieldStatus = (field: FlywheelConfigField) => {
    const overridden = data.overridden.includes(field);
    const queuedReset = resets.includes(field);
    const showReset = queuedReset
      ? false
      : overridden || form[field].trim() !== String(data.defaults[field]);
    return (
      <span className="setting-status">
        {field in patch && (
          <span className="setting-badge modified">Modified</span>
        )}
        {overridden && !queuedReset ? (
          <span className="setting-badge">Overridden</span>
        ) : (
          <span className="setting-badge default">Default</span>
        )}
        {showReset && (
          <button
            type="button"
            className="setting-reset"
            onClick={() => reset(field)}
          >
            Reset to default
          </button>
        )}
      </span>
    );
  };

  const rowFooter = (field: FlywheelConfigField, hint: ReactNode) => {
    const problem = clientErrors[field] ?? fieldErrors[field];
    return (
      <>
        <p className="admin-pane-hint">{hint}</p>
        {problem && (
          <p className="admin-error" role="alert">
            {problem}
          </p>
        )}
      </>
    );
  };

  const knownPair = (pairs ?? []).some((item) => item.pair === form.pair);

  return (
    <>
      <section className="admin-pane">
        <p className="admin-pane-hint setting-tab-intro">
          What the tick does when it wakes up. Stored server-side in the
          settings KV, so a change here reaches the next tick without touching
          the Mac — the runner reads these, never writes them.
        </p>

        <div className="setting-field">
          <label className="setting-label" htmlFor="flywheel-pair">
            Pair
            {fieldStatus("pair")}
          </label>
          <select
            id="flywheel-pair"
            className="admin-input"
            value={form.pair}
            aria-invalid={fieldErrors.pair ? true : undefined}
            onChange={(event) => set("pair", event.target.value)}
          >
            {!knownPair && form.pair && (
              <option value={form.pair}>{form.pair} (unknown)</option>
            )}
            {(pairs ?? []).map((item) => (
              <option key={item.pair} value={item.pair}>
                {languageFlag(item.source_language) ?? ""}{" "}
                {languageName(item.source_language)} {" → "}
                {languageFlag(item.target_language) ?? ""}{" "}
                {languageName(item.target_language)} ({item.pair})
              </option>
            ))}
          </select>
          {rowFooter(
            "pair",
            <>
              The pair every tick works on — whose queue it tops up and whose
              candidates it judges. The Status tab&rsquo;s selector only changes
              what you are looking at; this is what the loop runs.
            </>,
          )}
        </div>

        {DIALS.map((dial) => (
          <div className="setting-field" key={dial.field}>
            <label className="setting-label" htmlFor={`flywheel-${dial.field}`}>
              {dial.label}
              {fieldStatus(dial.field)}
            </label>
            <input
              id={`flywheel-${dial.field}`}
              className="admin-input setting-version flywheel-number"
              type="number"
              inputMode="numeric"
              min={dial.min}
              max={dial.max}
              value={form[dial.field]}
              aria-invalid={
                clientErrors[dial.field] || fieldErrors[dial.field]
                  ? true
                  : undefined
              }
              aria-describedby={`flywheel-${dial.field}-range`}
              onChange={(event) => set(dial.field, event.target.value)}
            />
            <span className="flywheel-range" id={`flywheel-${dial.field}-range`}>
              {dial.min.toLocaleString("en-US")}&ndash;
              {dial.max.toLocaleString("en-US")}
              {" · default "}
              {data.defaults[dial.field].toLocaleString("en-US")}
              {dial.field === "tick_period_seconds" &&
                periodSummary(form.tick_period_seconds) && (
                  <> · {periodSummary(form.tick_period_seconds)}</>
                )}
            </span>
            {rowFooter(dial.field, dial.hint)}
          </div>
        ))}

        <div className="setting-actions">
          <button
            type="button"
            className="admin-btn primary"
            onClick={() => void save()}
            disabled={!dirty || blocked || saving || dirtyFields.length === 0}
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
          {blocked ? (
            <span className="admin-error">
              Fix the highlighted field{Object.keys(clientErrors).length === 1 ? "" : "s"}{" "}
              before saving.
            </span>
          ) : (
            dirty &&
            !saving && (
              <span className="admin-muted">
                {dirtyFields.length} unsaved change
                {dirtyFields.length === 1 ? "" : "s"} · auto-refresh paused
              </span>
            )
          )}
        </div>
        {/* A 422 that mapped onto fields is already shown on those rows; the
            transport-level message ("responded 422") would only repeat it
            worse. Anything unmapped still needs saying here. */}
        {saveError &&
          (Object.keys(fieldErrors).length > 0 ? (
            <p className="admin-error">
              The server rejected {Object.keys(fieldErrors).length} field
              {Object.keys(fieldErrors).length === 1 ? "" : "s"} — see the
              message{Object.keys(fieldErrors).length === 1 ? "" : "s"} above.
              Nothing was saved.
            </p>
          ) : (
            <p className="admin-error">{saveError}</p>
          ))}
        {notice && <p className="flywheel-notice">{notice}</p>}
      </section>

      <ReadOnlyBlock
        tick={tick}
        state={state}
        now={now}
        digestIssue={data.digest_issue ?? tick?.digest_issue ?? null}
      />
    </>
  );
}

// Everything about the loop that the web deliberately cannot change: the pause
// marker lives on the Mac, and the digest issue is the tick's own bookkeeping.
function ReadOnlyBlock({
  tick,
  state,
  now,
  digestIssue,
}: {
  tick: FlywheelTick | null;
  state: TickState;
  now: number;
  digestIssue: number | null;
}) {
  return (
    <section className="admin-pane flywheel-readonly">
      <div className="flywheel-readonly-head">
        <h2>Not settable from here</h2>
        <span className={`incubator-pill state-${state}`}>
          <span aria-hidden="true" className="incubator-pill-dot" />
          {TICK_LABEL[state]}
        </span>
      </div>

      <dl className="flywheel-readonly-grid">
        <div>
          <dt>Pause switch</dt>
          <dd>
            <code>make flywheel-pause</code> on the Mac (
            <code>make flywheel-resume</code>
            {" to lift it). Deliberately not a web control — a stop must work when the network doesn’t."}
            {state === "paused" && (
              <strong className="flywheel-readonly-flag">
                {" "}
                The loop is paused right now.
              </strong>
            )}
          </dd>
        </div>
        <div>
          <dt>Digest issue</dt>
          <dd>
            {digestIssue != null ? (
              <a
                href={`${ISSUES}/${digestIssue}`}
                target="_blank"
                rel="noreferrer"
              >
                VocabCards#{digestIssue} ↗
              </a>
            ) : (
              <span className="admin-muted">
                none yet — the tick opens the standing thread on its first run
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt>Last heartbeat</dt>
          <dd>
            {state === "none" ? (
              <span className="admin-muted">
                The tick hasn&rsquo;t reported yet.
              </span>
            ) : (
              <>
                {relativeTime(tick?.ts, now)}
                <span className="admin-muted"> · {absoluteTime(tick?.ts)}</span>
                <br />
                {integer(tick?.queue_depth)} in queue ·{" "}
                {integer(tick?.verdicts_since_last)} verdicts since last ·{" "}
                {integer(tick?.generated)} generated
                {tick?.note && (
                  <>
                    <br />
                    <span className="admin-muted">{tick.note}</span>
                  </>
                )}
              </>
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}
