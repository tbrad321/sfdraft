import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Captain draft page",
};

export default function CaptainCodeLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
