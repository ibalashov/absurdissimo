"use client";

// Tab strip shared by the review queues (VocabCards #707, #740). The review
// panel is one workflow with three surfaces — keyword candidates, scenes and
// images — so each page renders this strip and the pair carries across the
// switch. Styling reuses the existing .pack-tabs / .pack-tab chrome.

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/admin/keywords/review", label: "Keywords" },
  { href: "/admin/scenes/review", label: "Scenes" },
  { href: "/admin/images/review", label: "Images" },
];

export default function ReviewTabs({ pair }: { pair?: string }) {
  const pathname = usePathname();
  const suffix = pair ? `?pair=${encodeURIComponent(pair)}` : "";
  return (
    <nav className="pack-tabs" aria-label="Review queues">
      {TABS.map((tab) => (
        <Link
          key={tab.href}
          className={`pack-tab${pathname === tab.href ? " active" : ""}`}
          href={`${tab.href}${suffix}`}
          aria-current={pathname === tab.href ? "page" : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
