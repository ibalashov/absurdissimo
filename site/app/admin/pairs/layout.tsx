import type { Metadata } from "next";
import "./pairs.css";

export const metadata: Metadata = {
  title: "Pairs — Admin — Absurdissimo",
};

export default function PairsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
