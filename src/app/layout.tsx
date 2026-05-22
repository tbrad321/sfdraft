import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Draft board",
  description: "Golf draft board",
  icons: {
    icon: "/icon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="masters-theme antialiased">
        {children}
      </body>
    </html>
  );
}
