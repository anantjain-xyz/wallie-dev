import type { Metadata } from "next";
import Link from "next/link";

import { GlassFill } from "@/components/ui/glass";

import { DocsPage } from "./docs-page";
import styles from "./docs.module.css";

const description =
  "Use Wallie’s Factory API to read sessions, runs, and artifacts from an approved repository.";

export const metadata: Metadata = {
  title: "API docs",
  description,
  alternates: { canonical: "/docs" },
};

const destinations = [
  {
    id: "quickstart",
    href: "/docs/quickstart",
    title: "Quickstart",
    description: "List sessions with a read-only machine token, then fetch one by ID.",
  },
  {
    id: "reference",
    href: "/docs/api",
    title: "API reference",
    description:
      "Find session, run, and artifact operations, required scopes, and response shapes.",
  },
  {
    id: "openapi",
    href: "/api/v1/openapi.json",
    title: "OpenAPI JSON",
    description: "Read the full machine-readable Factory API contract.",
  },
];

export default function DocsOverviewPage() {
  return (
    <DocsPage path="/docs">
      <article className={styles.overview}>
        <header>
          <h1>Wallie API docs</h1>
          <p className={styles.version}>Factory API v1</p>
          <p className={styles.lede}>
            {description} With the right permissions, you can also start and update sessions.
          </p>
        </header>

        <div className={styles.overviewBody}>
          <section aria-labelledby="start-here">
            <h2 id="start-here">Start here</h2>
            <ul className={styles.destinations} role="list">
              {destinations.map(({ id, href, title, description }) => (
                <li key={href}>
                  <a
                    href={href}
                    aria-labelledby={`start-${id}`}
                    aria-describedby={`start-${id}-detail`}
                  >
                    <span id={`start-${id}`} className={styles.destinationTitle}>
                      {id === "quickstart" ? <GlassFill material="tinted" trigger="a" /> : null}
                      {title}
                    </span>
                    <span id={`start-${id}-detail`} className={styles.destinationDetail}>
                      {description}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </section>

          <section className={styles.access} aria-labelledby="access">
            <h2 id="access">How access works</h2>
            <p>
              API access is scoped to a workspace, factory, and approved repository. To get started,
              ask a factory manager for a machine token with{" "}
              <Link href="/docs/quickstart#authentication" prefetch={false}>
                Read sessions
              </Link>{" "}
              access.
            </p>
          </section>
        </div>
      </article>
    </DocsPage>
  );
}
