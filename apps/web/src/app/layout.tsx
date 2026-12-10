import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Frontline Onboard", template: "%s · Frontline Onboard" },
  description: "Frontline workers onboard on WhatsApp in English or Hindi: KYC, bank details, first shift, with a person one message away.",
};

const nav = "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans">
        <header className="border-b border-zinc-200 dark:border-zinc-800">
          <nav className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-4 text-sm">
            <Link href="/" className="font-semibold">
              Frontline Onboard
            </Link>
            <Link href="/" className={nav}>
              Dashboard
            </Link>
            <Link href="/workers" className={nav}>
              Workers
            </Link>
            <Link href="/setup" className={nav}>
              FAQ, shifts and number
            </Link>
          </nav>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
      </body>
    </html>
  );
}
