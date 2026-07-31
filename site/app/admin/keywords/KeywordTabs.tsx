"use client";

// Tab strip over the two keyword-store views (VocabCards #729): the flat
// candidate list and the by-word rollup. Same store, two altitudes — so each
// page renders this strip. The pair is server-stored (useAdminPair), so it
// carries across the switch without a query param. Styling reuses the
// existing .pack-tabs / .pack-tab chrome.

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/admin/keywords", label: "Keywords" },
  { href: "/admin/keywords/words", label: "By word" },
];

export default function KeywordTabs() {
  const pathname = usePathname();
  return (
    <nav className="pack-tabs" aria-label="Keyword views">
      {TABS.map((tab) => (
        <Link
          key={tab.href}
          className={`pack-tab${pathname === tab.href ? " active" : ""}`}
          href={tab.href}
          aria-current={pathname === tab.href ? "page" : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
