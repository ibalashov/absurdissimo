import type { Metadata } from "next";
// Shared admin control styles (.admin-pane, .admin-btn, .admin-input,
// .pack-tabs) come from the starter-pack manager; image-review.css adds only
// the tile-wall chrome on top.
import "../starter-packs/starter-packs.css";
// The review queues share their tally, hints and empty-state chrome.
import "../keywords/review/review.css";

export const metadata: Metadata = { title: "Images — Admin — Absurdissimo" };

export default function ImagesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return <>{children}</>;
}
