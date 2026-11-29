import type { Metadata } from "next";
import type { ReactNode } from "react";

import styles from "./docs.module.css";

export const metadata: Metadata = {
  openGraph: null,
  twitter: null,
};

export default function DocsLayout({ children }: { children: ReactNode }) {
  return <div className={styles.page}>{children}</div>;
}
