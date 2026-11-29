import Link from "next/link";
import type { ReactNode } from "react";

import { WallieMark } from "@/components/shared/wallie-mark";

import styles from "./docs.module.css";

const pages = [
  { href: "/docs", title: "Overview" },
  { href: "/docs/quickstart", title: "Quickstart" },
  { href: "/docs/api", title: "API reference" },
] as const;

export function DocsPage({
  path,
  children,
}: {
  path: (typeof pages)[number]["href"];
  children: ReactNode;
}) {
  return (
    <>
      <div className={styles.mastFrame}>
        <header className={styles.mast}>
          <Link className={styles.brand} href="/" prefetch={false} aria-label="Wallie home">
            <WallieMark />
            Wallie
          </Link>
          <nav aria-label="API documentation">
            {pages.map(({ href, title }) => (
              <Link
                key={href}
                href={href}
                prefetch={false}
                aria-current={href === path ? "page" : undefined}
              >
                {title}
              </Link>
            ))}
            <a className={styles.specLink} href="/api/v1/openapi.json">
              OpenAPI JSON
            </a>
          </nav>
        </header>
      </div>
      <main className={styles.main} id="main-content" tabIndex={-1}>
        {children}
      </main>
    </>
  );
}
