import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { DocsPage } from "../docs-page";
import styles from "../docs.module.css";
import { exampleSessionId, getSessionCommand, listSessionsCommand } from "./commands";

export const metadata: Metadata = {
  title: "API quickstart",
  description: "Use a read-only Wallie machine token to list and fetch factory sessions.",
  alternates: { canonical: "/docs/quickstart" },
};

const steps = {
  authentication: {
    number: 1,
    label: "Machine token",
    title: "Create a read-only machine token",
  },
  environment: { number: 2, label: "Shell setup", title: "Set your shell environment" },
  "list-sessions": { number: 3, label: "List sessions", title: "List sessions" },
  "get-session": { number: 4, label: "Fetch session", title: "Fetch that session" },
} as const;

function QuickstartStep({ id, children }: { id: keyof typeof steps; children: ReactNode }) {
  const { number, title } = steps[id];

  return (
    <section aria-labelledby={id}>
      <h2 id={id} tabIndex={-1}>
        <span className={styles.stepNumber} aria-hidden="true">
          {number}
        </span>{" "}
        {title}
      </h2>
      {children}
    </section>
  );
}

export default function ApiQuickstartPage() {
  return (
    <DocsPage path="/docs/quickstart">
      <article className={styles.guide}>
        <header>
          <h1>API quickstart</h1>
          <p>List sessions in a factory and fetch one by ID with a read-only machine token.</p>
          <p>
            You’ll need a shell with curl and a factory manager who can issue tokens on your Wallie
            instance.
          </p>
        </header>

        <nav className={styles.steps} aria-label="Quickstart steps">
          {Object.entries(steps).map(([id, { number, label }]) => (
            <a key={id} href={`#${id}`}>
              <span className={styles.indexNumber} aria-hidden="true">
                {number}
              </span>{" "}
              <span>{label}</span>
            </a>
          ))}
          <a href="#troubleshooting">
            <span>Access denied</span>
          </a>
        </nav>

        <QuickstartStep id="authentication">
          <p>
            Ask a factory manager to complete these steps in <strong>Governance</strong>:
          </p>
          <ol>
            <li>
              Select the factory. Under <strong>Service principals</strong>, choose{" "}
              <strong>New service principal</strong>, enter a name for your integration, then choose{" "}
              <strong>Create service principal</strong>.
            </li>
            <li>
              On the principal’s page, select the intended <strong>Writable repository</strong>, the{" "}
              <strong>Execution policy</strong>, a <strong>Budget payer</strong>, and a future
              expiry. Under <strong>Machine command scopes</strong>, select only{" "}
              <strong>Read sessions</strong> and choose <strong>Approve grant</strong>.
            </li>
            <li>
              Open the approved grant and go to <strong>Machine tokens</strong>. Enter a{" "}
              <strong>Token name</strong>, select only <strong>Read sessions</strong>, then choose{" "}
              <strong>Create machine token</strong> and <strong>Copy token</strong>. The credential
              is shown once.
            </li>
          </ol>
          <p>
            Set <strong>Expires at (optional)</strong> before creating the token if it should expire
            before the grant. Access ends when the grant expires, changes version, or is revoked.
            Use <strong>Revoke token</strong> in the grant’s token list if the credential is exposed
            or no longer needed.
          </p>
        </QuickstartStep>

        <QuickstartStep id="environment">
          <p>
            Ask your manager for the canonical workspace and factory UUIDs for the grant. Replace
            the examples below with those UUIDs. Slugs and GitHub repository IDs won’t work.
          </p>
          <pre
            aria-label="Example workspace and factory environment variables"
            role="group"
            tabIndex={0}
            translate="no"
          >
            <code>{`export WALLIE_WORKSPACE_ID=11111111-1111-4111-8111-111111111111
export WALLIE_FACTORY_ID=22222222-2222-4222-8222-222222222222`}</code>
          </pre>
          <p>
            Load the credential into <code>WALLIE_API_TOKEN</code> from your secret store or private
            environment. Keep it out of source, shell history, and logs, and run these commands with
            shell tracing off.
          </p>
          <p>
            The commands default to <code>https://www.wallie.dev</code>. For a self-hosted instance
            that supports the Factory API, set <code>WALLIE_API_ORIGIN</code> to its trusted HTTPS
            origin, such as <code>https://wallie.example.com</code>, without a trailing slash.
          </p>
        </QuickstartStep>

        <QuickstartStep id="list-sessions">
          <p>
            Request up to one session from the granted repository. The command sends the token in
            the <code>Authorization: Bearer</code> header.
          </p>
          <pre aria-label="List sessions curl command" role="group" tabIndex={0} translate="no">
            <code>{listSessionsCommand}</code>
          </pre>
          <p>Example HTTP 200 response, with some fields omitted:</p>
          <pre aria-label="Example session list response" role="group" tabIndex={0} translate="no">
            <code>{`{
  "items": [
    {
      "id": "${exampleSessionId}",
      "number": 12,
      "title": "Review release notes",
      "status": "approved"
    }
  ],
  "nextCursor": null
}`}</code>
          </pre>
          <p>
            An empty page, <code>{'{"items":[],"nextCursor":null}'}</code>, is also a success. It
            means no sessions are visible to this grant. If you expected one, check which repository
            the grant covers.
          </p>
        </QuickstartStep>

        <QuickstartStep id="get-session">
          <p>
            If the list returned a session, copy its <code>items[0].id</code> UUID and replace the
            example below. Don’t use the display <code>number</code>. Run this in the same shell;
            the response is the session object itself.
          </p>
          <pre aria-label="Fetch a session curl command" role="group" tabIndex={0} translate="no">
            <code>{getSessionCommand}</code>
          </pre>
        </QuickstartStep>

        <section aria-labelledby="troubleshooting">
          <h2 id="troubleshooting" tabIndex={-1}>
            If access is denied
          </h2>
          <ul>
            <li>
              <strong>401 Unauthorized:</strong> Check that the shell has the current token and the
              URL uses the matching workspace and factory UUIDs. Ask the manager for a new token if
              it expired, was revoked, or its grant changed.
            </li>
            <li>
              <strong>403 Forbidden:</strong> Ask the manager to check that both the grant and the
              token include <strong>Read sessions</strong> (<code>sessions:read</code>).
            </li>
          </ul>
          <p>
            If your integration already uses Wallie OAuth, it can send an API-audience access token
            with <code>sessions:read</code> in the same Bearer header. An MCP-audience token won’t
            work with this API.
          </p>
          <p>
            See the <Link href="/docs/api">API reference</Link> for error responses and other
            operations.
          </p>
        </section>
      </article>
    </DocsPage>
  );
}
