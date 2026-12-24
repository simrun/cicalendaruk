import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Devon | CI Calendar UK",
  description: "Calendar of Contact Improvisation events in Devon",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
