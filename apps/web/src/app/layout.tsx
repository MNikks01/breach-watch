import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Breach Watch", template: "%s · Breach Watch" },
  description: "Watches public breach feeds and the news for your vendors, and alerts you when one of them is hit.",
};

// The API key exists only at run time: a page rendered during the build would say forever that it is missing.
export const dynamic = "force-dynamic";

const nav = "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans">
        <header className="border-b border-zinc-200 dark:border-zinc-800">
          <nav className="mx-auto flex max-w-5xl items-center gap-6 px-4 py-4 text-sm">
            <Link href="/" className="font-semibold">
              Breach Watch
            </Link>
            <Link href="/vendors" className={nav}>
              Vendors
            </Link>
            <Link href="/feeds" className={nav}>
              Feeds
            </Link>
            <Link href="/settings" className={nav}>
              Settings
            </Link>
          </nav>
        </header>
        <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
        <footer className="mx-auto max-w-5xl px-4 pb-8 text-xs text-zinc-600 dark:text-zinc-400">
          Breach data from Have I Been Pwned is licensed CC BY 4.0. An alert is a lead to check with the vendor, not a confirmed incident.
        </footer>
      </body>
    </html>
  );
}
