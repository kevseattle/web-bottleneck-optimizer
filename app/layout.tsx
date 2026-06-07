import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Web Bottleneck Optimizer",
  description:
    "Analyze any public website for performance bottlenecks and get actionable, deterministic optimization fixes.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
