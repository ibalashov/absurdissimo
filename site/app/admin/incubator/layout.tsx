import type { Metadata } from "next";
import "../starter-packs/starter-packs.css";
import "../settings/settings.css";
import "./incubator.css";

export const metadata: Metadata = { title: "Incubator — Admin — Absurdissimo" };

export default function IncubatorLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return <>{children}</>;
}
