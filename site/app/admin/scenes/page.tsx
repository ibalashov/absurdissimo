import { redirect } from "next/navigation";

// /admin/scenes is the section root; the only surface it has today is the
// review queue.
export default function ScenesIndexPage() {
  redirect("/admin/scenes/review");
}
