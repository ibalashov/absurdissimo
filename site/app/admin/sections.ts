// Registry driving the admin shell (VocabCards #363): the sidebar nav and the
// landing page both render from this list, so a future section (corpus
// browser, quality-lab views, retire tooling) is one entry here plus its page
// under app/admin/ — no layout work.

export interface AdminSection {
  title: string;
  href: string;
  description: string;
}

export const ADMIN_SECTIONS: AdminSection[] = [
  {
    title: "Cards",
    href: "/admin/cards",
    description:
      "Inspect every generated card: table, gallery, by-word, and stats views.",
  },
  {
    title: "Pairs",
    href: "/admin/pairs",
    description:
      "Compare pair readiness, content coverage, pack status, and recent usage.",
  },
  {
    title: "Starter packs",
    href: "/admin/starter-packs",
    description:
      "Curate each pair's starter pack: select, order, and generate cards.",
  },
  {
    title: "Keywords",
    href: "/admin/keywords",
    description:
      "Review, rank, reject, and propose candidates in the keyword store.",
  },
  {
    title: "Keyword review",
    href: "/admin/keywords/review",
    description:
      "Fast keyboard triage of keyword candidates: approve, don't know, reject.",
  },
  {
    title: "Scene review",
    href: "/admin/scenes/review",
    description:
      "Fast keyboard triage of generated cards: approve, don't know, reject with a reason tag.",
  },
  {
    title: "Image review",
    href: "/admin/images/review",
    description:
      "Grid of unvetted card images: bulk-select the bad ones and regenerate them in one click.",
  },
  {
    title: "Keywords seed",
    href: "/admin/keywords-seed",
    description:
      "Bulk-seed keyword candidates from curated sets or a manual word list.",
  },
  {
    title: "Incubator",
    href: "/admin/incubator",
    description:
      "Is the quality flywheel alive? Tick heartbeat, queue health, verdict throughput, prompt performance.",
  },
  {
    title: "Association quality",
    href: "/admin/labs",
    description:
      "Run generation batches and compare association quality across models.",
  },
  {
    title: "Accent lab",
    href: "/admin/labs/accent",
    description:
      "Compare US-only and dual-accent IPA prompts on English source words.",
  },
  {
    title: "Two-step lab",
    href: "/admin/labs/two-step",
    description:
      "Compare one-shot generation with a filtered keyword-first pipeline.",
  },
  {
    title: "Runtime settings",
    href: "/admin/settings",
    description:
      "Change the live generation model, prompt, prompt version, and default absurdity.",
  },
  {
    title: "Word info",
    href: "/admin/word-info",
    description:
      "Review per-pair seed status and browse seeded or live word info rows.",
  },
];
