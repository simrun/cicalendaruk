import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Northern England | CI Calendar UK",
  description: "Calendar of Contact Improvisation events in Northern England",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
