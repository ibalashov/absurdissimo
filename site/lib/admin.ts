// Client for the admin API (VocabCards #364/#365/#366). Everything here is
// admin-session gated server-side: calls carry the community bearer token from
// localStorage (lib/auth.ts getToken) as an Authorization header — the same
// channel as community writes, NOT the vc_admin_token cookie, which exists
// solely for the /admin server layout's gate. Client-only, like community.ts.

import { API_BASE, type PairSummary, type WordInfo } from "./api";
import { clearAuth, getToken } from "./auth";

export type ImageStatus = "ready" | "pending" | "none";

// One association as the admin endpoints return it. The three sources vary
// slightly in shape (pack cards carry `position`, browse rows carry
// `in_starter_pack`, generate/detail carry `image_status`), so the extras are
// optional on one shared type.
export interface AdminCard {
  association_id: number;
  word: string;
  display_word?: string;
  mnemonic: string;
  explanation: string;
  keyword?: string | null;
  word_info?: WordInfo | null;
  image_id?: string | null;
  image_url?: string | null;
  absurdity?: string | null;
  position?: number;
  in_starter_pack?: boolean;
  image_status?: ImageStatus;
}

export interface StarterPack {
  pair: string;
  cards: AdminCard[];
}

export interface AdminCardsPage {
  pair: string;
  page: number;
  page_size: number;
  total: number;
  cards: AdminCard[];
}

// Admin image_url values are relative paths — absolutize against the server.
// `width` requests a downscaled thumbnail (server whitelist 96|160|320); the
// inventory table/gallery render one image per row, and the full 1024² PNG is
// ~1.3 MB, so a full page pulled hundreds of MB and froze the tab. Relative
// urls (every admin image_url) gain `?w=`; an already-absolute url is left
// alone (a bucket URL wouldn't honor it anyway).
export function adminImageUrl(imageUrl: string, width?: number): string {
  if (imageUrl.startsWith("http")) return imageUrl;
  const suffix = width ? `?w=${width}` : "";
  return `${API_BASE}${imageUrl}${suffix}`;
}

// Carries the HTTP status so callers can branch on the API's meaningful
// conflicts (409 already-member / stale order, 404 unknown word or member).
// `detail` keeps the raw error body so a form can map a 422 back onto the
// field that caused it instead of only showing the flattened message.
export class AdminApiError extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export function isAdminStatus(err: unknown, status: number): boolean {
  return err instanceof AdminApiError && err.status === status;
}

async function adminFetch<T>(
  path: string,
  init?: { method?: string; json?: unknown },
): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: string | undefined;
  if (init?.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method: init?.method ?? "GET",
    headers,
    body,
    cache: "no-store",
  });
  if (res.status === 401) {
    // Expired/revoked session: drop it (mirrors community.ts) so the nav
    // falls back to signed-out and re-offers sign-in.
    clearAuth();
    throw new AdminApiError(401, "Your session expired — sign in again.");
  }
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : detail && typeof detail.message === "string"
          ? detail.message
          : `Admin API ${path} responded ${res.status}`;
    throw new AdminApiError(res.status, message, detail);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

// Whether the current session is an allowlisted admin (GET /admin/me → 200).
// Memoized per token, so the nav probe costs at most one request per session;
// anonymous visitors never hit the network. A non-admin's 403 resolves false
// without touching the stored session (the gate is a uniform 403, never 401).
let adminProbe: { token: string; result: Promise<boolean> } | null = null;

export function checkIsAdmin(): Promise<boolean> {
  const token = getToken();
  if (!token) return Promise.resolve(false);
  if (adminProbe?.token !== token) {
    adminProbe = {
      token,
      result: adminFetch<{ email: string }>("/admin/me").then(
        () => true,
        () => false,
      ),
    };
  }
  return adminProbe.result;
}

// Every enabled pack pair, corpus content or not (VocabCards #540).
// /public/pairs only lists pairs that have active cards, so admin pair
// pickers built on it went empty — indistinguishable from an outage — on an
// empty corpus. Same entry shape as /public/pairs (counts fixed at 0, which
// no admin page reads). Disabled pairs are intentionally excluded. Unlike
// fetchPairsLive this throws on failure, so callers can tell "server
// unreachable" from "no pairs configured".
export interface AdminPairsResponse {
  pairs: PairSummary[];
  active_pair: string | null;
}

export async function fetchAdminPairs(): Promise<AdminPairsResponse> {
  const data = await adminFetch<AdminPairsResponse>("/admin/pairs");
  return {
    pairs: data?.pairs ?? [],
    active_pair: data?.active_pair ?? null,
  };
}

// Cross-pair operational overview (#631). Counts are kept nullable where the
// backend distinguishes "not shipped/not measured" from a real zero.
export interface PairOverviewRow {
  pair: string;
  source_language: string;
  target_language: string;
  status: "prod" | "dev" | "disabled";
  corpus: {
    word_count: number;
    association_count: number;
  };
  word_info: {
    prompt_versions: string[];
    entry_count: number;
  };
  keywords: {
    verified_word_count: number;
  };
  starter_pack: {
    card_count: number;
  };
  dict_pack: {
    shipped: boolean | null;
    entry_count: number | null;
  };
  usage: {
    cards_served_7d: number;
    cards_served_30d: number;
  };
}

export interface PairOverviewResponse {
  pairs: PairOverviewRow[];
}

export function fetchPairOverview(): Promise<PairOverviewResponse> {
  return adminFetch<PairOverviewResponse>("/admin/pairs/overview");
}

export function updatePairStatuses(
  prodPairs: string[],
  disabledPairs: string[],
): Promise<unknown> {
  return adminFetch("/admin/settings", {
    method: "PUT",
    json: {
      prod_pairs: prodPairs.join(","),
      disabled_pairs: disabledPairs.join(","),
    },
  });
}

export function updateAdminActivePair(pair: string | null): Promise<unknown> {
  return adminFetch("/admin/settings", {
    method: "PUT",
    json: { admin_active_pair: pair },
  });
}

// Keyword review store (VocabCards #601). These shapes deliberately mirror
// the server contract pinned in VocabCards #600; the server may land after
// this client, so callers surface normal AdminApiError states while absent.
export type KeywordStatus = "candidate" | "verified" | "rejected";

export interface AdminKeyword {
  id: number;
  word: string;
  keyword: string;
  status: KeywordStatus;
  check_verdict: string | boolean | null;
  origin: string;
  model: string | null;
  effort: string | null;
  accent?: string | null;
  created_at: string;
  rank: number | null;
  used_in_cards: number;
}

// Server-side sort whitelist (`used_in_cards` is computed post-query there,
// so it is not sortable).
export type KeywordSortKey =
  | "created" | "word" | "keyword" | "status" | "check" | "origin"
  | "model" | "effort" | "rank";

export interface AdminKeywordsPage {
  items: AdminKeyword[];
  total: number;
  // Rows are (word, keyword) pairs; `distinct` is how many distinct normalized
  // keywords those rows cover — the same keyword recurs across words.
  distinct: number;
  page?: number;
  page_size?: number;
}

export function fetchAdminKeywords(values: {
  pair: string;
  status: KeywordStatus | "all";
  q?: string;
  page?: number;
  page_size?: number;
  sort?: KeywordSortKey;
  dir?: "asc" | "desc";
}): Promise<AdminKeywordsPage> {
  const params = new URLSearchParams({ pair: values.pair, status: values.status });
  if (values.q) params.set("q", values.q);
  if (values.page) params.set("page", String(values.page));
  if (values.page_size) params.set("page_size", String(values.page_size));
  if (values.sort) params.set("sort", values.sort);
  if (values.dir) params.set("dir", values.dir);
  return adminFetch<AdminKeywordsPage>(`/admin/keywords?${params.toString()}`);
}

// One row of the by-word rollup: how many keywords the word carries in each
// status, and `status` — what it currently serves (a verified keyword wins, an
// unchecked candidate still serves, otherwise nothing is left).
export interface AdminKeywordWord {
  word: string;
  status: KeywordStatus;
  total: number;
  verified: number;
  candidate: number;
  rejected: number;
  usable: number;
  unreviewed: number;
  used_in_cards: number;
  last_created: string;
}

export function fetchAdminKeywordWords(pair: string, q = ""): Promise<{ items: AdminKeywordWord[] }> {
  const params = new URLSearchParams({ pair });
  if (q) params.set("q", q);
  return adminFetch<{ items: AdminKeywordWord[] }>(`/admin/keywords/words?${params.toString()}`);
}

export interface ReviewQueueItem {
  id: number;
  word: string;
  keyword: string;
  rank: number | null;
  transcription: string | null;
  // British IPA when stored (VocabCards#686); null on older server payloads.
  transcription_uk?: string | null;
  // Which pronunciation the LLM anchored this candidate on: us | uk | same.
  accent?: string | null;
  definition: string | null;
  emoji: string | null;
  // Second pass (VocabCards#749): the last verdict was "unclear", so the row
  // came back at the queue tail. Absent on older server payloads.
  revisit?: boolean;
}

export type ReviewVerdict = "approve" | "unsure" | "reject";

export function fetchKeywordReviewQueue(
  pair: string,
  limit = 100,
): Promise<{ items: ReviewQueueItem[]; remaining: number }> {
  const params = new URLSearchParams({ pair, limit: String(limit) });
  return adminFetch(`/admin/keywords/review-queue?${params.toString()}`);
}

export function postKeywordReview(
  id: number,
  verdict: ReviewVerdict,
): Promise<{ id: number; status: KeywordStatus; reviewed_verdict: string }> {
  return adminFetch(`/admin/keywords/${id}/review`, {
    method: "POST",
    json: { verdict },
  });
}

// A keyword typed by the admin rather than generated (VocabCards #732): stored
// verified at rank 0 with `origin: "human"`, so it serves ahead of every
// generated candidate. `created` is false when the keyword already existed —
// including one the LLM had proposed, which is promoted in place.
export function addManualKeyword(values: {
  pair: string;
  word: string;
  keyword: string;
}): Promise<AdminKeyword & { created: boolean }> {
  return adminFetch("/admin/keywords/manual", { method: "POST", json: values });
}

// ---- Scene (card) review queue (VocabCards #706/#707) ----------------------
// Same verdict vocabulary as keywords, plus a reason tag: required on reject,
// optional on "unclear", forbidden on approve (the server enforces all
// three, so the UI must not send a reason with an approve).

export interface CardReviewQueueItem {
  id: number;
  source_language: string;
  target_language: string;
  word: string;
  keyword: string | null;
  mnemonic: string;
  explanation: string | null;
  prompt_version: string | null;
  model: string | null;
  image_id: string | null;
  // Relative server path; absolutize with adminImageUrl().
  image_url: string | null;
  created_at: string;
}

export const CARD_REVIEW_REASONS = [
  "weak-link",
  "not-absurd",
  "keyword-mismatch",
  "grammar",
  "other",
] as const;

export type CardReviewReason = (typeof CARD_REVIEW_REASONS)[number];

export interface CardReviewQueuePage {
  items: CardReviewQueueItem[];
  remaining: number;
  page: number;
  page_size: number;
}

export function fetchCardReviewQueue(
  pair: string,
  page = 1,
  pageSize = 50,
): Promise<CardReviewQueuePage> {
  const params = new URLSearchParams({
    pair,
    page: String(page),
    page_size: String(pageSize),
  });
  return adminFetch(`/admin/cards/review-queue?${params.toString()}`);
}

export interface CardReviewResult {
  id: number;
  word: string;
  reviewed_verdict: ReviewVerdict;
  reviewed_at: string;
  review_reason: CardReviewReason | null;
  hidden: boolean;
}

export function postCardReview(
  id: number,
  verdict: ReviewVerdict,
  reason?: CardReviewReason | null,
): Promise<CardReviewResult> {
  return adminFetch(`/admin/cards/${id}/review`, {
    method: "POST",
    json: reason ? { verdict, reason } : { verdict },
  });
}

// ---- Image review queue (VocabCards #739/#740) -----------------------------
// A separate queue from scene review: the verdict is about the concrete
// rendered image (keyed server-side by image digest), so regenerating a card
// repoints its image_id and the card re-enters this queue by itself. Queue
// semantics — no page param, a refetch always returns the first N unreviewed.

export interface ImageReviewQueueItem {
  id: number;
  word: string;
  display_word: string;
  keyword: string | null;
  mnemonic: string;
  explanation: string | null;
  image_id: string | null;
  // Relative server path; absolutize with adminImageUrl().
  image_url: string | null;
  image_status: ImageStatus;
  created_at: string;
  // Community vote standing (VocabCards #744). Net-negative cards are never
  // served, so the review screen grays their image out and won't regenerate it.
  vote_score: number;
  upvotes: number;
  downvotes: number;
}

export interface ImageReviewQueuePage {
  items: ImageReviewQueueItem[];
  remaining: number;
}

export function adminImageReviewQueue(
  pair: string,
  pageSize = 24,
): Promise<ImageReviewQueuePage> {
  const params = new URLSearchParams({ pair, page_size: String(pageSize) });
  return adminFetch(`/admin/images/review-queue?${params.toString()}`);
}

// One call settles a whole screen: `approve` stamps each card's current image
// digest as good, `regenerate` stamps it rejected and kicks a fresh render in
// the background (poll those ids with pollAdminCardImage). Either list may be
// empty; an id in both is a 422.
export function postAdminImageReview(body: {
  approve: number[];
  regenerate: number[];
}): Promise<{ approved: number; regenerating: number }> {
  return adminFetch("/admin/images/review", { method: "POST", json: body });
}

export function setAdminKeywordVerdict(
  id: number,
  status: "verified" | "rejected",
): Promise<AdminKeyword> {
  return adminFetch<AdminKeyword>(`/admin/keywords/${id}/verdict`, {
    method: "POST",
    json: { status },
  });
}

export function setAdminKeywordRank(id: number, rank: number): Promise<AdminKeyword> {
  return adminFetch<AdminKeyword>(`/admin/keywords/${id}/rank`, {
    method: "POST",
    json: { rank },
  });
}

export function proposeAdminKeywords(values: {
  pair: string;
  word: string;
  oversample?: number;
}): Promise<AdminKeyword[]> {
  return adminFetch<AdminKeyword[]>("/admin/keywords/propose", {
    method: "POST",
    json: values,
  });
}

// Bulk keyword seeding (VocabCards #608). The server endpoints intentionally
// land separately; keeping the pinned contract here lets the admin page build
// and surface the normal API error while that deployment is absent.
export interface KeywordSeedSet {
  name?: string;
  words: string[];
}

export interface KeywordSeedSetsResponse {
  pair: string;
  source?: string;
  sets: KeywordSeedSet[];
}

export interface KeywordSeedRequest {
  pair: string;
  words: string[];
  model: string;
  reasoning_effort: string | null;
  // null tells the server to follow its runtime keyword_oversample setting
  // (VocabCards #642); a number overrides it for this run only.
  oversample: number | null;
}

export interface KeywordSeedPreview {
  total: number;
  already_covered: number;
  pending: number;
  unit_estimate_usd: number;
  projected_usd: number;
}

export interface KeywordSeedStatus {
  active: boolean;
  pair: string | null;
  total: number | null;
  pending: number | null;
  completed: number | null;
  skipped: number | null;
  spent_usd: number | null;
  current_word: string | null;
  error: string | null;
}

export function fetchKeywordSeedSets(
  pair: string,
): Promise<KeywordSeedSetsResponse> {
  return adminFetch(
    `/admin/starter-pack/${encodeURIComponent(pair)}/seed-sets`,
  );
}

export function previewKeywordSeed(
  values: KeywordSeedRequest,
): Promise<KeywordSeedPreview> {
  return adminFetch("/admin/keywords/seed/preview", {
    method: "POST",
    json: values,
  });
}

export function startKeywordSeed(
  values: KeywordSeedRequest,
): Promise<KeywordSeedStatus> {
  return adminFetch("/admin/keywords/seed", {
    method: "POST",
    json: values,
  });
}

export function fetchKeywordSeedStatus(): Promise<KeywordSeedStatus> {
  return adminFetch("/admin/keywords/seed/status");
}

export function fetchStarterPack(pair: string): Promise<StarterPack> {
  return adminFetch<StarterPack>(
    `/admin/starter-pack/${encodeURIComponent(pair)}`,
  );
}

// 201 on success; 404 = id not in this pair; 409 = already a member.
export async function addToStarterPack(
  pair: string,
  associationId: number,
): Promise<void> {
  await adminFetch<unknown>(`/admin/starter-pack/${encodeURIComponent(pair)}`, {
    method: "POST",
    json: { association_id: associationId },
  });
}

// 404 = not a member (already gone).
export async function removeFromStarterPack(
  pair: string,
  associationId: number,
): Promise<void> {
  await adminFetch<unknown>(
    `/admin/starter-pack/${encodeURIComponent(pair)}/${associationId}`,
    { method: "DELETE" },
  );
}

// Full-list PUT; 409 unless the ids are exactly the current membership
// (stale view — refetch the pack and tell the admin).
export async function reorderStarterPack(
  pair: string,
  associationIds: number[],
): Promise<void> {
  await adminFetch<unknown>(
    `/admin/starter-pack/${encodeURIComponent(pair)}/order`,
    { method: "PUT", json: { association_ids: associationIds } },
  );
}

// Empty q lists the whole corpus for the pair, paged (page_size 50).
export function searchAdminCards(
  pair: string,
  q: string,
  page: number,
): Promise<AdminCardsPage> {
  const params = new URLSearchParams({ pair, page: String(page) });
  if (q) params.set("q", q);
  return adminFetch<AdminCardsPage>(`/admin/cards?${params.toString()}`);
}

// absurdity_level defaults to 'quirky' server-side; avoid_association_id is
// the re-roll mechanism (regenerate steering away from the shown card).
// 404 = word not in the pair's vocabulary; 422 = invalid word.
export function generateAdminCard(
  word: string,
  pair: string,
  avoidAssociationId?: number,
  absurdityLevel?: string,
): Promise<AdminCard> {
  return adminFetch<AdminCard>(`/admin/cards/generate`, {
    method: "POST",
    json: {
      word,
      pair,
      ...(avoidAssociationId !== undefined
        ? { avoid_association_id: avoidAssociationId }
        : {}),
      ...(absurdityLevel ? { absurdity_level: absurdityLevel } : {}),
    },
  });
}

// What the hide cascade cleared. The card is soft-retired (append-only corpus,
// fully reversible server-side — nothing is destroyed), unpinned from the
// starter pack, and its community entry hidden.
export interface HiddenCard {
  association_id: number;
  hidden: boolean;
  unpinned_from_starter_pack: boolean;
  community_entry_hidden: boolean;
}

// Hide an inappropriate/broken card (VocabCards #390): a reversible suspension —
// soft-retire the corpus row and cascade (starter pack + community), keeping the
// record. 404 = unknown id; idempotent for an already-hidden card. `pair` is the
// card's pair, used only to revalidate the decks that showed it.
export async function hideAdminCard(
  associationId: number,
  pair: string,
): Promise<HiddenCard> {
  const result = await adminFetch<HiddenCard>(
    `/admin/cards/${associationId}/hide`,
    { method: "POST" },
  );
  // The hide already succeeded server-side; now bust the ISR-cached decks that
  // showed this pair so the card vanishes from the site within seconds instead
  // of the ~1h window. Best-effort — a failed revalidation just falls back to
  // the timer, so never let it surface as a hide failure.
  await requestDeckRevalidate(pair).catch(() => {});
  return result;
}

// Ping the same-origin site route that revalidates the home/pair/lang decks for
// `pair` (VocabCards #390). Carries the admin token so the route can confirm the
// caller is an admin before spending regeneration. Not via adminFetch: this is a
// site route, not the API server.
async function requestDeckRevalidate(pair: string): Promise<void> {
  const token = getToken();
  if (!token) return;
  await fetch(`/api/revalidate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ pair }),
  });
}

export interface StarterBatch {
  pair: string;
  scene: string;
  words: string[];
}

// Themed batch to seed an empty pack (#366): the server invents one coherent,
// positive scene and returns up to `count` medium-hard, verb-leaning source
// words that populate it (deduped, real dictionary lemmas). The caller then
// generates a card per word via generateAdminCard.
export function suggestStarterBatch(
  pair: string,
  count: number,
): Promise<StarterBatch> {
  return adminFetch<StarterBatch>(
    `/admin/starter-pack/${encodeURIComponent(pair)}/suggest`,
    { method: "POST", json: { count } },
  );
}

export interface SeedSet {
  name: string;
  words: string[];
}

export interface SeedSets {
  pair: string;
  // Human-readable provenance of the sets (e.g. "NGSL 1.2 ∩ Oxford 3000/5000
  // CEFR"); null when the pair has no committed sets.
  source: string | null;
  sets: SeedSet[];
}

// Committed seed word sets for the pair (VocabCards #595/#596): nested
// seed-20 ⊂ seed-50 ⊂ seed-100 candidate lists built offline from pedagogical
// sources and shipped with the server. Empty `sets` for pairs without them —
// the seed pane only shows the pre-select when non-empty.
export function getSeedSets(pair: string): Promise<SeedSets> {
  return adminFetch<SeedSets>(
    `/admin/starter-pack/${encodeURIComponent(pair)}/seed-sets`,
  );
}

// Association-quality lab (#426). These calls deliberately share adminFetch
// with starter packs: both use the community bearer token client-side while
// the parent /admin layout enforces the allowlist server-side.
export interface LabConfig {
  key: string;
  provider: string;
  model: string;
  params: Record<string, unknown>;
  prompt_ref: string;
  input_usd_per_mtok: number;
  output_usd_per_mtok: number;
  unit_price_usd: number;
  // Present on accent-experiment run config rows (#572); its presence is how
  // the accent page recognizes its own runs in the shared runs list.
  ipa_mode?: "us" | "both";
  flow?: "one_shot" | "two_step";
  keyword_prompt_ref?: string;
  oversample?: number;
}

export interface LabGenerationStep {
  step: "keywords" | "scene";
  latency_ms?: number | null;
  tokens_in?: number | null;
  tokens_out?: number | null;
  cost_usd?: number | null;
}

export interface LabGenerationCandidates {
  raw: string[];
  rejected: Record<string, string>;
  offered: string[];
  off_list: boolean;
}

export interface LabGeneration {
  id: number;
  word: string;
  config_key: string;
  provider: string;
  model: string;
  params: Record<string, unknown>;
  prompt_ref: string;
  keyword?: string | null;
  mnemonic?: string | null;
  explanation?: string | null;
  strategy?: string | null;
  tokens_in?: number | null;
  tokens_out?: number | null;
  cost_usd?: number | null;
  latency_ms?: number | null;
  error?: string | null;
  raw_response?: string | null;
  judge_scores?: Record<string, number | string> | string | null;
  judge_total?: number | null;
  judge_model?: string | null;
  ipa_mode?: "us" | "both" | null;
  chosen_accent?: "us" | "uk" | null;
  flow?: "one_shot" | "two_step" | null;
  steps?: LabGenerationStep[] | null;
  candidates?: LabGenerationCandidates | null;
}

export type AccentDivergence = "stress" | "vowel" | "rhoticity";

export interface AccentWord {
  word: string;
  // Null on hand-entered words absent from the divergence fixture — those run
  // US-only in the "both" arm.
  ipa_us: string | null;
  ipa_uk: string | null;
  divergence: AccentDivergence | null;
}

export interface LabPick {
  word: string;
  generation_id: number;
}

export interface LabRun {
  id: number;
  source_language: string;
  target_language: string;
  absurdity: string;
  status: "running" | "done" | "error";
  created_at: string;
  words: string[];
  configs: LabConfig[];
  projected_cost_usd: number;
  actual_cost_usd?: number | null;
  generations?: LabGeneration[];
  picks?: LabPick[];
  accent_words?: Record<string, Omit<AccentWord, "word">>;
}

export interface LabRunPage {
  page: number;
  page_size: number;
  total: number;
  runs: LabRun[];
}

export interface LabSample {
  pair: string;
  words: string[];
  bands: string[];
}

// Saved prompt template (#427). Append-only server-side: saving always creates
// a new row, so a run's stored "lab:<id>" ref forever resolves to exactly the
// text that generated its cards.
export interface LabPrompt {
  id: number;
  name: string;
  body: string;
  created_at: string;
}

// The production prompt, exposed so the UI can seed new templates from it.
export interface LabProdPrompt {
  ref: string;
  body: string;
  prompt_version: number;
}

export interface LabPromptsResponse {
  prompts: LabPrompt[];
  prod: LabProdPrompt;
  // Absent until the two-step server support (#584) is deployed.
  builtins?: Array<{ ref: string; name: string; body: string }>;
}

export function fetchLabPrompts(): Promise<LabPromptsResponse> {
  return adminFetch("/admin/labs/prompts");
}

// 422 (malformed braces / unknown placeholders) surfaces the server's string
// detail via AdminApiError.message — callers show it verbatim.
export function createLabPrompt(
  name: string,
  body: string,
): Promise<LabPrompt> {
  return adminFetch("/admin/labs/prompts", {
    method: "POST",
    json: { name, body },
  });
}

// One run entry: a config key plus the prompt it runs with ("prod:v4" or
// "lab:<id>"). The same key may appear repeatedly with different prompt_refs —
// that's the prompt-variant axis (#427).
export interface LabRunConfigEntry {
  key: string;
  prompt_ref: string;
  ipa_mode?: "us" | "both";
  flow?: "one_shot" | "two_step";
  keyword_prompt_ref?: string;
  oversample?: number;
}

export function fetchLabConfigs(): Promise<{ configs: LabConfig[] }> {
  return adminFetch("/admin/labs/configs");
}

export function startLabRun(body: {
  pair: string;
  absurdity: string;
  words: string[];
  configs: LabRunConfigEntry[];
  judge?: boolean;
}): Promise<{ run_id: number; projected_cost_usd: number }> {
  return adminFetch("/admin/labs/runs", { method: "POST", json: body });
}

export function fetchLabRun(id: number): Promise<LabRun> {
  return adminFetch(`/admin/labs/runs/${id}`);
}

// Omitting `pair` lists runs across all pairs (the history filter is optional).
export function fetchLabRuns(pair?: string, page = 1): Promise<LabRunPage> {
  const params = new URLSearchParams({ page: String(page) });
  if (pair) params.set("pair", pair);
  return adminFetch(`/admin/labs/runs?${params.toString()}`);
}

export function sampleLabWords(
  pair: string,
  n: number,
  bands: string[],
): Promise<LabSample> {
  const params = new URLSearchParams({
    pair,
    n: String(n),
    bands: bands.join(","),
  });
  return adminFetch(`/admin/labs/sample?${params.toString()}`);
}

export function sampleAccentWords(
  pair: string,
  n: number,
): Promise<{ words: AccentWord[] }> {
  const params = new URLSearchParams({ pair, n: String(n) });
  return adminFetch(`/admin/labs/accent/sample?${params.toString()}`);
}

export function lookupAccentWords(words: string[]): Promise<{ words: AccentWord[] }> {
  const params = new URLSearchParams({ words: words.join(",") });
  return adminFetch(`/admin/labs/accent/words?${params.toString()}`);
}

export async function pickLabGeneration(
  runId: number,
  word: string,
  generationId: number,
): Promise<void> {
  await adminFetch(`/admin/labs/runs/${runId}/picks`, {
    method: "PUT",
    json: { word, generation_id: generationId },
  });
}

// Card detail with image_status — polled (~3 s) after generation until the
// illustration is 'ready' ('none' means stop, there won't be one).
export function fetchAdminCard(associationId: number): Promise<AdminCard> {
  return adminFetch<AdminCard>(`/admin/cards/${associationId}`);
}

export const IMAGE_POLL_MS = 3000;
const IMAGE_POLL_MAX_ATTEMPTS = 40;

// Shared bounded poll for both initial image generation and admin regeneration.
export async function pollAdminCardImage(
  associationId: number,
  onCard: (card: AdminCard) => void,
  cancelled: () => boolean = () => false,
): Promise<AdminCard | null> {
  for (let attempt = 0; attempt < IMAGE_POLL_MAX_ATTEMPTS; attempt++) {
    const card = await fetchAdminCard(associationId);
    if (cancelled()) return null;
    onCard(card);
    if (card.image_status !== "pending") return card;
    await new Promise((resolve) => setTimeout(resolve, IMAGE_POLL_MS));
    if (cancelled()) return null;
  }
  throw new Error("Image rendering timed out — try again.");
}

export async function regenerateAdminCardImage(
  associationId: number,
): Promise<void> {
  await adminFetch(`/admin/cards/${associationId}/image/regenerate`, {
    method: "POST",
  });
}

// Runtime settings (VocabCards #433): admin-editable generation params (model,
// system prompt, prompt version, default absurdity) that were compile-time
// constants server-side. GET returns effective + default values, which fields
// are overridden, and the option lists for the dropdowns; PUT is a partial
// update — an omitted field is left as-is, and a field set back to its default
// clears the override.
export interface RuntimeSettings {
  model: string;
  system_prompt: string;
  prompt_version: number;
  default_absurdity_level: string;
  // Model tunables (VocabCards #460/#461). null = unset: the model keeps its
  // own default. Unlike the four fields above, whose default is a concrete
  // value, these are cleared by PUTting an explicit null — omitting the field
  // leaves it untouched.
  reasoning_effort: string | null;
  temperature: number | null;
  // Two-step generation (VocabCards #599/#605): concrete defaults like the
  // prompt fields above — setting a field back to its default clears the
  // override.
  keyword_prompt: string;
  scene_prompt: string;
  keyword_oversample: number;
  // Pipeline routing (VocabCards #626). On a keyword-store miss, true serves
  // the one-shot fallback immediately while keyword proposals run in the
  // background; false keeps both association calls inline.
  fast_path_on_miss: boolean;
  // Per-device hourly card quota (VocabCards #711) — a concrete default like
  // the prompt fields, so setting it back to the default clears the override.
  hourly_card_limit: number;
  // Per-span overrides (VocabCards #615). null = inherit the global
  // model/effort/temperature above — the raw override is returned, never the
  // resolved value, so the UI can render "inherits <global>". Cleared by
  // PUTting an explicit null, like the tunables.
  keyword_model: string | null;
  keyword_reasoning_effort: string | null;
  keyword_temperature: number | null;
  scene_model: string | null;
  scene_reasoning_effort: string | null;
  scene_temperature: number | null;
  oneshot_model: string | null;
  oneshot_reasoning_effort: string | null;
  oneshot_temperature: number | null;
  // word_info and image inherit nothing: their own compile-time defaults, so
  // (except the effort) they clear on default like the prompt fields.
  word_info_model: string;
  word_info_reasoning_effort: string | null;
  image_model: string;
  image_quality: string;
  image_prompt: string;
}

export type RuntimeSettingField = keyof RuntimeSettings;

export interface RuntimeSettingsResponse {
  effective: RuntimeSettings;
  defaults: RuntimeSettings;
  overridden: RuntimeSettingField[];
  model_options: string[];
  absurdity_options: string[];
  reasoning_effort_options: string[];
  // Model id → tunable params it supports ("reasoning_effort"/"temperature").
  // A tunable the selected model doesn't support is stored but inert — the UI
  // greys it out instead of hiding or clearing it.
  model_tunables: Record<string, string[]>;
  // Span-specific option lists (VocabCards #615): word_info is OpenAI-only and
  // images come from their own model registry.
  word_info_model_options: string[];
  image_model_options: string[];
  image_quality_options: string[];
}

export function fetchRuntimeSettings(): Promise<RuntimeSettingsResponse> {
  return adminFetch<RuntimeSettingsResponse>("/admin/settings");
}

// Per-pair word_info seed coverage (#557). Prompt versions are strings in the
// row data even though the current contract version is numeric.
export interface WordInfoStatusPair {
  pair: string;
  source_language: string;
  target_language: string;
  seeded_rows: number;
  seeded_prompt_versions: string[];
  seeded_at: string | null;
  live_rows: number;
  live_prompt_versions: string[];
}

export interface WordInfoStatusResponse {
  current_prompt_version: number;
  current_model: string;
  pairs: WordInfoStatusPair[];
}

export function fetchWordInfoStatus(): Promise<WordInfoStatusResponse> {
  return adminFetch<WordInfoStatusResponse>("/admin/word-info/status");
}

export interface WordInfoRow {
  word: string;
  gender: string | null;
  transcription: string;
  // British IPA (VocabCards#680); null for accent-invariant and LLM-only rows.
  transcription_uk: string | null;
  display_transcription: string;
  definition: string;
  emoji: string;
  model: string;
  prompt_version: string;
  created_at: string;
  expires_at: string | null;
  seeded: boolean;
}

export interface WordInfoRowsResponse {
  total: number;
  page: number;
  page_size: number;
  rows: WordInfoRow[];
}

export interface WordInfoRowsParams {
  pair: string;
  q?: string;
  status?: "all" | "seeded" | "live";
  suspect?: boolean;
  sort?: "word" | "created_at";
  order?: "asc" | "desc";
  page?: number;
  page_size?: number;
}

export function fetchWordInfoRows(
  values: WordInfoRowsParams,
): Promise<WordInfoRowsResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === "" || value === false) continue;
    params.set(key, String(value));
  }
  return adminFetch<WordInfoRowsResponse>(
    `/admin/word-info/rows?${params.toString()}`,
  );
}

// Only the fields present in `update` are changed. Server validates the model
// against model_options, the prompt template's placeholders, reasoning_effort
// against reasoning_effort_options, and temperature within [0, 2] — its 422
// detail surfaces through AdminApiError. reasoning_effort/temperature take an
// explicit null to clear (their default is unset).
export function updateRuntimeSettings(
  update: Partial<RuntimeSettings>,
): Promise<RuntimeSettingsResponse> {
  return adminFetch<RuntimeSettingsResponse>("/admin/settings", {
    method: "PUT",
    json: update,
  });
}

// Cards inventory (VocabCards #457/#458): every generation ever stored —
// hidden rows included — with the generation_details telemetry joined in.
// One row per generation (a card variant), NOT one per active word.

export interface InventoryRow {
  id: number;
  source_language: string;
  target_language: string;
  word: string;
  display_word: string;
  mnemonic: string;
  explanation: string;
  keyword: string | null;
  strategy: string | null;
  absurdity: string | null;
  prompt_version: string | null;
  model: string | null;
  provenance: string;
  audience: string | null;
  device_id: string | null;
  parent_generation_id: number | null;
  image_id: string | null;
  retired_at: string | null;
  created_at: string;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_usd: number | null;
  latency_ms: number | null;
  // Stamped at generation time, or derived server-side from the model name
  // for rows that predate the stamp.
  provider: string | null;
  effort: string | null;
  // Image-render telemetry from the image_details sidecar (VocabCards #464).
  // Provider derives to 'openai' server-side for legacy rows with an image;
  // legacy cost/latency stay null (the image model changed over time, so no
  // constant-cost backfill). Totals span text + image and are null only when
  // neither sidecar has data.
  image_provider: string | null;
  image_model: string | null;
  image_cost_usd: number | null;
  image_latency_ms: number | null;
  // Per-LLM-call telemetry from the generation_calls sidecar (VocabCards #621).
  // A card fans out across the word_info lookup, the two-step keyword + scene
  // calls (or the oneshot fallback); each call's cost/latency is its own
  // column. cost_usd/latency_ms above stay the summed "text total"
  // (keyword+scene+oneshot); total_cost/latency add lookup + image on top.
  // All null on rows generated before the sidecar existed.
  lookup_cost_usd: number | null;
  lookup_latency_ms: number | null;
  keyword_cost_usd: number | null;
  keyword_latency_ms: number | null;
  scene_cost_usd: number | null;
  scene_latency_ms: number | null;
  oneshot_cost_usd: number | null;
  oneshot_latency_ms: number | null;
  total_cost_usd: number | null;
  total_latency_ms: number | null;
  in_starter_pack: boolean;
  vote_score: number;
  status: "active" | "hidden";
  image_url: string | null;
  image_status: ImageStatus;
}

export interface InventoryPage {
  page: number;
  page_size: number;
  total: number;
  rows: InventoryRow[];
}

// Server-side filter set — mirrors GET /admin/cards/inventory's query params
// 1:1 (the server owns filtering/sorting; the corpus is too big to ship).
export interface InventoryFilters {
  pair?: string;
  q?: string;
  word?: string;
  model?: string;
  prompt_version?: string;
  provider?: string;
  audience?: string;
  absurdity?: string;
  status?: "active" | "hidden" | "";
  // Date-only values mean the whole named day (the server widens them).
  created_after?: string;
  created_before?: string;
}

function inventoryParams(filters: InventoryFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === "" || value === false) continue;
    params.set(key, String(value));
  }
  return params;
}

// Sort keys are server-whitelisted (422 otherwise) — keep in sync with
// association_store.INVENTORY_SORT_COLUMNS.
export type InventorySortKey =
  | "created_at"
  | "id"
  | "word"
  | "model"
  | "cost"
  | "latency"
  | "tokens_in"
  | "tokens_out"
  | "image_cost"
  | "image_latency"
  | "lookup_cost"
  | "lookup_latency"
  | "keyword_cost"
  | "keyword_latency"
  | "scene_cost"
  | "scene_latency"
  | "oneshot_cost"
  | "oneshot_latency"
  | "total_cost"
  | "total_latency"
  | "vote_score";

export function fetchCardInventory(
  filters: InventoryFilters,
  opts: {
    sort?: InventorySortKey;
    order?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  } = {},
): Promise<InventoryPage> {
  const params = inventoryParams(filters);
  if (opts.sort) params.set("sort", opts.sort);
  if (opts.order) params.set("order", opts.order);
  if (opts.page) params.set("page", String(opts.page));
  if (opts.pageSize) params.set("page_size", String(opts.pageSize));
  return adminFetch<InventoryPage>(
    `/admin/cards/inventory?${params.toString()}`,
  );
}

// group=word rollup: one group per (pair, word) under the same filters,
// newest generation first. Expanding a group = the flat inventory with
// word= + pair= set.
export interface InventoryWordGroup {
  source_language: string;
  target_language: string;
  word: string;
  display_word: string;
  variant_count: number;
  active_count: number;
  // Spend split (VocabCards #464): text and image sidecars separately, and
  // their sum — null only when no variant has telemetry on that side.
  text_cost_usd: number | null;
  image_cost_usd: number | null;
  total_cost_usd: number | null;
  first_created_at: string;
  last_created_at: string;
}

export interface InventoryWordGroupPage {
  page: number;
  page_size: number;
  total: number;
  groups: InventoryWordGroup[];
}

export function fetchCardWordGroups(
  filters: InventoryFilters,
  page = 1,
  pageSize?: number,
): Promise<InventoryWordGroupPage> {
  const params = inventoryParams(filters);
  params.set("group", "word");
  params.set("page", String(page));
  if (pageSize) params.set("page_size", String(pageSize));
  return adminFetch<InventoryWordGroupPage>(
    `/admin/cards/inventory?${params.toString()}`,
  );
}

// Aggregate rollup under the same filters. Keys mirror the server's
// INVENTORY_STATS_GROUPS whitelist. Telemetry aggregates cover the
// with_telemetry subset (legacy rows have no sidecar).
export type InventoryStatsGroup =
  | "model"
  | "prompt_version"
  | "provider"
  | "audience"
  | "absurdity"
  | "pair"
  | "day";

export interface InventoryStatsRow {
  grp: string | null;
  count: number;
  with_telemetry: number;
  with_image_telemetry: number;
  // Cost split (VocabCards #464): text / image sidecars and their grand
  // total; latency averaged per sidecar plus per-row text+image totals.
  text_cost_usd: number | null;
  image_cost_usd: number | null;
  total_cost_usd: number | null;
  avg_latency_ms: number | null;
  avg_image_latency_ms: number | null;
  avg_total_latency_ms: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  hidden: number;
}

export function fetchCardStats(
  filters: InventoryFilters,
  groupBy: InventoryStatsGroup,
): Promise<{ group_by: InventoryStatsGroup; rows: InventoryStatsRow[] }> {
  const params = inventoryParams(filters);
  params.set("group_by", groupBy);
  return adminFetch(`/admin/cards/stats?${params.toString()}`);
}

// Lineage/sibling summary rows on the detail payload.
export interface GenerationSummary {
  id: number;
  word: string;
  mnemonic: string;
  keyword: string | null;
  absurdity: string | null;
  model: string | null;
  prompt_version: string | null;
  image_id: string | null;
  image_url: string | null;
  image_status: ImageStatus;
  retired_at: string | null;
  status: "active" | "hidden";
  created_at: string;
}

// The expanded-row payload: everything too heavy or too niche for the list —
// raw LLM response, prompt inputs, regenerate lineage, sibling variants.
export interface CardGenerationDetail
  extends Omit<InventoryRow, "in_starter_pack" | "vote_score"> {
  word_info: WordInfo;
  input_definition: string | null;
  grandfathered: boolean;
  raw_response: string | null;
  provider_request_id: string | null;
  // The generating / image-rendering requests' PostHog $ai_trace_id
  // (VocabCards#480); null on rows stored before the server persisted them.
  trace_id: string | null;
  image_trace_id: string | null;
  error: string | null;
  parent: GenerationSummary | null;
  children: GenerationSummary[];
  siblings: GenerationSummary[];
}

export function fetchCardGenerationDetail(
  associationId: number,
): Promise<CardGenerationDetail> {
  return adminFetch<CardGenerationDetail>(
    `/admin/cards/${associationId}/details`,
  );
}

// Flywheel scoreboard (VocabCards #705, epic #702) — the one read behind the
// Incubator dashboard: keyword review verdicts grouped by prompt_ref x model,
// the live review-queue depth, and verdicts per day over the window.
export interface FlywheelVerdictStats {
  approve: number;
  unsure: number;
  reject: number;
  total: number;
  // null, never 0, when the group has no verdicts: "unknown" must not render
  // as a 0% approval rate (the server is deliberate about this).
  approval_rate: number | null;
}

export interface FlywheelPromptGroup extends FlywheelVerdictStats {
  prompt_ref: string | null;
  model: string | null;
}

export interface FlywheelDay extends FlywheelVerdictStats {
  date: string;
}

export interface FlywheelKeywords {
  by_prompt: FlywheelPromptGroup[];
  totals: FlywheelVerdictStats;
  queue_depth: number;
  throughput: FlywheelDay[];
}

// Scene verdicts (VocabCards #706): same shape as the keyword section, except
// cards group by the scene `prompt_version` rather than a keyword prompt_ref.
export interface FlywheelCardPromptGroup extends FlywheelVerdictStats {
  prompt_version: string | null;
  model: string | null;
}

export interface FlywheelCards {
  by_prompt: FlywheelCardPromptGroup[];
  totals: FlywheelVerdictStats;
  queue_depth: number;
  throughput: FlywheelDay[];
}

export type FlywheelTickStatus = "ok" | "paused" | "locked" | "error";

// Heartbeat written by the local tick runner (VocabCards #716). The whole
// section is optional: until the runner ships one, the dashboard renders
// "no heartbeat yet" rather than an error.
export interface FlywheelTick {
  ts: string | null;
  status: FlywheelTickStatus | string | null;
  queue_depth: number | null;
  verdicts_since_last: number | null;
  generated: number | null;
  // Issue number of the standing digest thread in the VocabCards repo.
  digest_issue: number | null;
  note: string | null;
  // Nominal cadence, as the runner words it (e.g. "2h").
  period: string | number | null;
  stale: boolean | null;
}

export interface FlywheelScoreboard {
  pair: string;
  keywords: FlywheelKeywords;
  // Live since #706 — same shape as `keywords`, keyed on prompt_version.
  cards: FlywheelCards | null;
  tick?: FlywheelTick | null;
}

export function fetchFlywheelScoreboard(
  pair: string,
  days: number,
): Promise<FlywheelScoreboard> {
  const params = new URLSearchParams({ pair, days: String(days) });
  return adminFetch<FlywheelScoreboard>(
    `/admin/flywheel/scoreboard?${params.toString()}`,
  );
}

// Flywheel config (VocabCards #726/#727) — the tick's dials, moved out of the
// runner's local config.json into the settings KV so the Incubator page can
// read and change them. Same override/default contract as the generation
// settings (`effective` + compile-time `defaults` + `overridden`), on its own
// endpoint: these never appear in the /admin/settings payload.
export const FLYWHEEL_CONFIG_FIELDS = [
  "pair",
  "daily_target",
  "queue_floor",
  "topup_words",
  "max_generations",
  "max_judgements",
  "tick_period_seconds",
] as const;

export type FlywheelConfigField = (typeof FLYWHEEL_CONFIG_FIELDS)[number];

export interface FlywheelConfig {
  pair: string;
  daily_target: number;
  queue_floor: number;
  topup_words: number;
  max_generations: number;
  max_judgements: number;
  tick_period_seconds: number;
}

export interface FlywheelConfigResponse {
  effective: FlywheelConfig;
  defaults: FlywheelConfig;
  overridden: FlywheelConfigField[];
  // Tick-owned status, not a dial: the standing digest thread's issue number.
  digest_issue: number | null;
}

// A partial update. An explicit null clears the override for that key, which
// is how "reset to default" is expressed — distinct from typing the default
// value, which stores it as an override.
export type FlywheelConfigPatch = Partial<
  Record<FlywheelConfigField, string | number | null>
>;

export function fetchFlywheelConfig(): Promise<FlywheelConfigResponse> {
  return adminFetch<FlywheelConfigResponse>("/admin/flywheel/config");
}

export function updateFlywheelConfig(
  patch: FlywheelConfigPatch,
): Promise<FlywheelConfigResponse> {
  return adminFetch<FlywheelConfigResponse>("/admin/flywheel/config", {
    method: "PUT",
    json: patch,
  });
}

function isConfigField(value: unknown): value is FlywheelConfigField {
  return (
    typeof value === "string" &&
    (FLYWHEEL_CONFIG_FIELDS as readonly string[]).includes(value)
  );
}

// Map a rejected PUT back onto the fields that caused it. FastAPI can phrase a
// 422 three ways depending on whether the endpoint validates by model or by
// hand, so all three are accepted and anything unrecognised stays a form-level
// error (the caller keeps showing err.message alongside these).
export function flywheelFieldErrors(
  err: unknown,
): Partial<Record<FlywheelConfigField, string>> {
  const out: Partial<Record<FlywheelConfigField, string>> = {};
  if (!(err instanceof AdminApiError)) return out;
  const detail = err.detail;

  // 1. Pydantic's list of {loc, msg}.
  if (Array.isArray(detail)) {
    for (const item of detail) {
      if (!item || typeof item !== "object") continue;
      const entry = item as { loc?: unknown; msg?: unknown };
      const loc = Array.isArray(entry.loc) ? entry.loc : [];
      const field = [...loc].reverse().find(isConfigField);
      if (field && typeof entry.msg === "string") out[field] ??= entry.msg;
    }
    return out;
  }

  if (detail && typeof detail === "object") {
    const record = detail as Record<string, unknown>;
    // 2. A single {field, message} object.
    if (isConfigField(record.field)) {
      const message = record.message ?? record.detail ?? record.msg;
      out[record.field] =
        typeof message === "string" ? message : "Rejected by the server.";
      return out;
    }
    // 3. A {field: message} map.
    for (const [key, value] of Object.entries(record)) {
      if (isConfigField(key) && typeof value === "string") out[key] = value;
    }
    return out;
  }

  // 4. A plain string that names exactly one field — attach it there rather
  // than only at form level, so the offending row is the one that lights up.
  if (typeof detail === "string") {
    const named = FLYWHEEL_CONFIG_FIELDS.filter((field) =>
      detail.includes(field),
    );
    if (named.length === 1) out[named[0]] = detail;
  }
  return out;
}
