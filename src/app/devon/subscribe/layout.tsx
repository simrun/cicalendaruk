import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Subscribe to Devon | CI Calendar UK",
  description: "Lets you subscribe to the Devon calendar feed",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
