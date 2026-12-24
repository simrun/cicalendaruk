import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Stroud & Gloucestershire | CI Calendar UK",
  description:
    "Calendar of Contact Improvisation events in Stroud & Gloucestershire",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
