import type { Metadata } from "next";
// Shared admin control styles (.admin-pane, .admin-btn, .admin-input,
// .pack-tabs) come from the starter-pack manager; scenes.css adds only the
// review-card chrome on top.
import "../starter-packs/starter-packs.css";
// The two review queues share their tally, hints and empty-state chrome.
import "../keywords/review/review.css";

export const metadata: Metadata = { title: "Scenes — Admin — Absurdissimo" };

export default function ScenesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return <>{children}</>;
}
