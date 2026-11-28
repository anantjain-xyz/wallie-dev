import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { WallieMark } from "@/components/shared/wallie-mark";

import styles from "./docs.module.css";

export const metadata: Metadata = {
  openGraph: null,
  twitter: null,
};

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className={styles.page}>
      <header className={styles.mast}>
        <Link className={styles.brand} href="/" prefetch={false} aria-label="Wallie home">
          <WallieMark />
          Wallie
        </Link>
        <nav aria-label="API documentation">
          <Link href="/docs" prefetch={false}>
            Overview
          </Link>
          <Link href="/docs/quickstart" prefetch={false}>
            Quickstart
          </Link>
          <Link href="/docs/api" prefetch={false}>
            API reference
          </Link>
          <a href="/api/v1/openapi.json">OpenAPI JSON</a>
        </nav>
      </header>
      <main className={styles.main} id="main-content" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
