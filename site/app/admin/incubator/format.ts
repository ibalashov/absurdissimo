// Formatting and tick-state helpers shared by the Incubator page's two tabs
// (Status and Settings, VocabCards #727). Both render the same heartbeat, so
// the pill state and the "12 min ago" clock live here rather than being
// duplicated per tab.

import type { FlywheelTick } from "@/lib/admin";

export type TickState = "none" | "ok" | "paused" | "stale" | "locked" | "error";

export const TICK_LABEL: Record<TickState, string> = {
  none: "No heartbeat yet",
  ok: "Running",
  paused: "Paused",
  stale: "Stale",
  locked: "Locked",
  error: "Error",
};

// Prominence order: a paused loop and an errored loop both matter more than
// the freshness flag that would also be set on them.
export function tickState(tick: FlywheelTick | null | undefined): TickState {
  if (!tick || !tick.ts) return "none";
  if (tick.status === "error") return "error";
  if (tick.status === "paused") return "paused";
  if (tick.stale) return "stale";
  if (tick.status === "locked") return "locked";
  return "ok";
}

export function integer(value: number | null | undefined): string {
  return value == null ? "—" : value.toLocaleString("en-US");
}

export function percent(rate: number | null | undefined): string {
  // null is "no verdicts yet", which must never render as 0%.
  return rate == null ? "—" : `${(Math.round(rate * 1000) / 10).toFixed(1)}%`;
}

export function relativeTime(iso: string | null | undefined, now: number): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

export function absoluteTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function cadence(period: string | number | null | undefined): string | null {
  if (period == null) return null;
  if (typeof period === "string") return period;
  // A numeric period is seconds.
  if (period >= 3600) return `${Math.round((period / 3600) * 10) / 10}h`;
  return `${Math.round(period / 60)}m`;
}

export const ISSUES = "https://github.com/ibalashov/VocabCards/issues";
