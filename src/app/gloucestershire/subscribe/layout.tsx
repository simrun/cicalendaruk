import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Subscribe to Stroud & Gloucestershire | CI Calendar UK",
  description:
    "Lets you subscribe to the Stroud & Gloucestershire calendar feed",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
