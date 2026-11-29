import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";

import { DocsPage } from "../docs-page";
import styles from "../docs.module.css";
import {
  exampleIds,
  factoryApiPrefix,
  referenceOperations,
  type ReferenceOperation,
} from "./reference";

export const metadata: Metadata = {
  title: "Factory API reference",
  description:
    "Wallie Factory API endpoints for sessions, conversations, runs, artifacts, and session commands.",
  alternates: { canonical: "/docs/api" },
};

const shellSetup = [
  `WALLIE_WORKSPACE_ID=${exampleIds.workspace}`,
  `WALLIE_FACTORY_ID=${exampleIds.factory}`,
  `SESSION_ID=${exampleIds.session}`,
  'ORIGIN="${WALLIE_API_ORIGIN:-https://www.wallie.dev}"',
  'BASE="${ORIGIN%/}/api/v1/workspaces/$WALLIE_WORKSPACE_ID/factories/$WALLIE_FACTORY_ID"',
].join("\n");

const errors = [
  [400, "A path, query parameter, cursor, key, or JSON body is invalid."],
  [
    401,
    "A live Wallie bearer credential is required. The response includes WWW-Authenticate: Bearer.",
  ],
  [403, "The credential lacks the requested scope or factory access."],
  [404, "The requested resource is absent, deleted, or outside the approved scope."],
  [
    409,
    "The request or admission conflicts, or the write intent is stale. Check code before retrying.",
  ],
  [410, "The read target is retained but lacks readable content or provenance."],
  [413, "The write body exceeds 256 KiB (262,144 bytes)."],
  [415, "The write requires application/json."],
  [422, "The current factory or agent configuration cannot admit the session."],
  [
    429,
    "A workspace or service principal rate or concurrency limit applies. Wait for Retry-After.",
  ],
  [503, "The service is temporarily unavailable. Back off before retrying."],
] as const;

const referenceTopics = [
  ["authentication-and-paths", "Authentication and paths"],
  ["pagination", "Pagination and conversation resume"],
  ["session-status-and-review", "Session status and human review"],
  ["write-requests", "Write requests and idempotency"],
  ["errors-and-limits", "Errors and limits"],
] as const;

function ReferenceIndex() {
  return (
    <nav className={styles.referenceIndex} aria-label="API reference contents">
      <h2>On this page</h2>
      <div className={styles.indexGroups}>
        {(["GET", "POST"] as const).map((method) => (
          <div className={styles.indexGroup} key={method}>
            <p>
              {method === "GET" ? "Read" : "Write"} (<code translate="no">{method}</code>)
            </p>
            <ul role="list">
              {referenceOperations
                .filter((operation) => operation.method === method)
                .map(({ id, title }) => (
                  <li key={id}>
                    <a href={`#${id}`} aria-label={`${method}: ${title}`}>
                      {title}
                    </a>
                  </li>
                ))}
            </ul>
          </div>
        ))}
        <div className={styles.indexGroup}>
          <p>Reference topics</p>
          <ul role="list">
            {referenceTopics.map(([id, title]) => (
              <li key={id}>
                <a href={`#${id}`}>{title}</a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </nav>
  );
}

function CodeExample({ label, children }: { label: string; children: string }) {
  return (
    <figure>
      <figcaption>{label}</figcaption>
      <pre tabIndex={0} role="group" aria-label={label} translate="no">
        <code>{children}</code>
      </pre>
    </figure>
  );
}

function requestExample({ suffix, query, body }: ReferenceOperation) {
  const path = suffix.replace(
    /\{([a-z]+)Id\}/g,
    (_, resource: string) => `$${resource.toUpperCase()}_ID`,
  );
  const url = `$BASE${path}${query ? `?${new URLSearchParams(query)}` : ""}`;
  const curl = [
    `curl -q -sS --proto '=https'${body ? " --request POST" : ""} \\`,
    `  --header @<(printf 'Authorization: Bearer %s\\n' "$WALLIE_API_TOKEN") \\`,
  ];
  if (body) {
    curl.push(
      '  --header "Content-Type: application/json" \\',
      '  --header "Idempotency-Key: $IDEMPOTENCY_KEY" \\',
      `  --data-binary @- "${url}" <<'JSON'`,
      JSON.stringify(body, null, 2),
      "JSON",
    );
  } else {
    curl.push(`  "${url}"`);
  }
  return curl.join("\n");
}

function BreakableToken({ text, before }: { text: string; before: RegExp }) {
  const [first, ...rest] = text.split(before);

  return (
    <>
      {first}
      {rest.map((part, index) => (
        <Fragment key={`${part}-${index}`}>
          <wbr />
          {part}
        </Fragment>
      ))}
    </>
  );
}

function OperationSection({ operation }: { operation: ReferenceOperation }) {
  return (
    <section aria-labelledby={operation.id}>
      <h2 id={operation.id}>{operation.title}</h2>
      <div className={styles.signature}>
        <p>
          <code translate="no">
            <strong>{operation.method}</strong>{" "}
            <span>
              <BreakableToken text={operation.suffix} before={/(?=\/)/} />
            </span>
          </code>
        </p>
        <p>
          Required scope: <code translate="no">{operation.scope}</code>
        </p>
      </div>
      <p>{operation.description}</p>

      <table className={styles.requestFields}>
        <caption>{operation.title}: request fields</caption>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Location</th>
            <th scope="col">Use</th>
          </tr>
        </thead>
        <tbody>
          {operation.fields.map(([name, location, description]) => (
            <tr key={name}>
              <th scope="row">
                <code translate="no">
                  <BreakableToken text={name} before={/(?<=[a-z])(?=[A-Z])/} />
                </code>
              </th>
              <td>{location}</td>
              <td>{description}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <CodeExample label={`${operation.title}: curl request`}>
        {requestExample(operation)}
      </CodeExample>
      <CodeExample
        label={`${operation.title}: ${operation.status} ${operation.status === 201 ? "Created" : "OK"} JSON response`}
      >
        {JSON.stringify(operation.response, null, 2)}
      </CodeExample>
    </section>
  );
}

export default function FactoryApiReferencePage() {
  return (
    <DocsPage path="/docs/api">
      <article>
        <header>
          <h1>Factory API reference</h1>
          <p>
            Read sessions, conversations, runs, and exact artifact versions, or submit a command to
            a session. Start with the <Link href="/docs/quickstart">quickstart</Link> for your first
            request. The <a href="/api/v1/openapi.json">OpenAPI JSON</a> is the machine-readable
            contract and also covers deployment observations.
          </p>
        </header>

        <div className={styles.referenceGrid}>
          <ReferenceIndex />
          <div className={styles.referenceContent}>
            <section aria-labelledby="authentication-and-paths">
              <h2 id="authentication-and-paths">Authentication and paths</h2>
              <p>
                Send <code>Authorization: Bearer $WALLIE_API_TOKEN</code> with a scoped machine
                token or a Wallie OAuth access token issued for the HTTP API. See{" "}
                <Link href="/docs/quickstart#authentication">authentication in the quickstart</Link>
                . The grant limits access to one factory and its approved writable repository. Reads
                only show sessions with a pinned definition or verified Git root in that repository.
              </p>
              <p>
                Every operation below starts with <code>{factoryApiPrefix}</code>. Both path IDs are
                required Wallie UUIDs, not slugs. A session’s UUID is <code>id</code>, not its
                display <code>number</code>. Detail reads and writes take no query parameters.
              </p>
              <p>
                Use Bash and curl for these examples. Set <code>WALLIE_API_TOKEN</code> privately
                and keep shell tracing off. Replace the example UUIDs and cursor strings with values
                from your own Wallie instance; the samples are independent. For a qualified
                self-hosted instance, set <code>WALLIE_API_ORIGIN</code> to its trusted HTTPS
                origin. The default uses the final hosted origin so bearer requests do not need to
                follow a redirect.
              </p>
              <CodeExample label="Shell variables with example UUIDs">{shellSetup}</CodeExample>
              <p>
                Use a returned session, run, artifact, or clarification ID to set{" "}
                <code>SESSION_ID</code>, <code>RUN_ID</code>, <code>ARTIFACT_ID</code>, or{" "}
                <code>CLARIFICATION_ID</code> for the corresponding example. Add <code>-i</code> to
                a curl command to see the status and headers.
              </p>
            </section>

            <section aria-labelledby="pagination">
              <h2 id="pagination">Pagination and conversation resume</h2>
              <p>
                List responses include <code>items</code> and a nullable <code>nextCursor</code>.
                Pass a non-null <code>nextCursor</code> as <code>cursor</code> on the same endpoint,
                workspace, factory, and filters. For runs, keep the same <code>sessionId</code>{" "}
                filter. Treat cursors as opaque; do not edit them or reuse them across resources.
                The empty sessions page <code>{'{"items":[],"nextCursor":null}'}</code> is a
                successful <code>200</code> response.
              </p>
              <p>
                Conversation pages default to <code>direction=before</code>. Use{" "}
                <code>nextCursor</code> in the same direction to continue paging. Separately, save
                the <code>resumeCursor</code> from the newest page you processed and pass{" "}
                <code>direction=after&amp;cursor=&lt;resumeCursor&gt;</code> to fetch newer
                messages. Keep that forward checkpoint when reading older pages. An empty page still
                provides a resume cursor, even if <code>nextCursor</code> is null.
              </p>
            </section>

            <section aria-labelledby="session-status-and-review">
              <h2 id="session-status-and-review">Session status and human review</h2>
              <p>
                Session status is <code>in_progress</code>, <code>awaiting_review</code>,{" "}
                <code>approved</code>, or <code>rejected</code>. Run status is separate:{" "}
                <code>queued</code>, <code>started</code>, <code>running</code>,{" "}
                <code>success</code>, <code>error</code>, or <code>canceled</code>. A run can
                publish an artifact, moving the session to <code>awaiting_review</code>. Read the
                session or run again for its current state after a command. Timestamps use ISO 8601.
              </p>
              <p>
                When <code>review</code> is present, send the human reviewer to{" "}
                <code>review.href</code>, relative to the Wallie origin. The signed-in Workbench
                targets that artifact version and review revision. If it’s superseded, the old
                review opens read-only; fetch the session again for the current review. A follow-up
                or clarification is not an approval. Artifact approval, delivery readiness, and a
                GitHub merge are separate outcomes.
              </p>
            </section>

            <section aria-labelledby="write-requests">
              <h2 id="write-requests">Write requests and idempotency</h2>
              <p>
                Every POST sends <code>Content-Type: application/json</code> with a body of at most
                256 KiB and a required <code>Idempotency-Key</code> UUID. Text limits count Unicode
                code points after trimming. Set <code>IDEMPOTENCY_KEY</code> to a fresh UUID for
                each new intent and keep it with the exact URL and body.
              </p>
              <p>
                After a timeout or lost reply, retry the same intent with the same key. Wallie
                rechecks current access and quota before returning an already committed receipt.
                Changing the intent under the same key returns <code>409 idempotency_conflict</code>
                . For <code>409 stale_intent</code>, fetch the session again, decide whether to act
                on the new state, and use a new key for that new intent.
              </p>
              <p>
                A receipt identifies the command (<code>receiptId</code>) and its session.{" "}
                <code>phaseStatus</code> records the session state at commit, not its live state.{" "}
                <code>replayed</code> tells you if the receipt came from a prior request.{" "}
                <code>canonicalUrl</code> opens the session in Wallie and{" "}
                <code>conversationUrl</code> points to its API conversation, which requires{" "}
                <code>sessions:read</code>. If a follow-up or answer returns{" "}
                <code>executionExhausted: true</code>, the input was recorded but no successor job
                or run was queued.
              </p>
            </section>

            {referenceOperations.map((operation) => (
              <OperationSection key={operation.id} operation={operation} />
            ))}

            <section aria-labelledby="errors-and-limits">
              <h2 id="errors-and-limits">Errors and limits</h2>
              <p>
                Protected responses are private and non-cacheable. Errors return JSON with a stable{" "}
                <code>code</code>, a human-readable <code>error</code>, and sometimes{" "}
                <code>retryAfterSeconds</code>.
              </p>
              <table className={styles.errorResponses}>
                <caption>HTTP error responses</caption>
                <thead>
                  <tr>
                    <th scope="col">Status</th>
                    <th scope="col">Meaning</th>
                  </tr>
                </thead>
                <tbody>
                  {errors.map(([status, meaning]) => (
                    <tr key={status}>
                      <th scope="row">{status}</th>
                      <td>{meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                By default, a workspace has 120 requests per rolling 60 seconds and 12 concurrent
                requests. Each service principal also has 60 requests per rolling 60 seconds and 4
                concurrent requests, shared across its credentials. The default concurrency lease is
                60 seconds. Deployments can configure different limits. These are API request
                limits, not limits on background runs.
              </p>
              <p>
                On <code>429 rate_limited</code> or <code>429 concurrency_limited</code>, wait at
                least the number of seconds in <code>Retry-After</code> (also returned as{" "}
                <code>retryAfterSeconds</code>) before trying again. If retrying a POST, keep the
                same key and intent.
              </p>
              <p>
                <Link href="/docs">Back to the docs overview</Link>
              </p>
            </section>
          </div>
        </div>
      </article>
    </DocsPage>
  );
}
