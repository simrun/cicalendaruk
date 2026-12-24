import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Subscribe to Northern England | CI Calendar UK",
  description: "Lets you subscribe to the Northern England calendar feed",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
