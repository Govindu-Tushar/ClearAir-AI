import type { Metadata } from "next";
import { AppShell } from "@/components/layout/AppShell";
import { QueryProvider } from "@/components/providers/QueryProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "CLEARAIR AI — Environmental Intelligence Platform",
  description:
    "Understand Your Air. Make Smarter Decisions. AI-powered environmental intelligence, air quality monitoring, and spatial telemetry analytics.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="deep-navy" suppressHydrationWarning>
      <body className="font-sans antialiased">
        <QueryProvider>
          <AppShell>{children}</AppShell>
        </QueryProvider>
      </body>
    </html>
  );
}
