import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { LINEAR_GRAPHQL_ENDPOINT, LINEAR_REQUEST_TIMEOUT_MS } from "@/lib/linear/client";

const pageSchema = z.object({
  nodes: z.array(
    z.object({
      id: z.string().min(1),
      stateId: z.string().min(1),
      startedAt: z.string().datetime({ offset: true }),
      endedAt: z.string().datetime({ offset: true }).nullable(),
    }),
  ),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
});
const issueSchema = z.object({
  id: z.string().uuid().toLowerCase(),
  updatedAt: z.string().datetime({ offset: true }),
  state: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  team: z.object({ id: z.string().min(1) }).nullable(),
  project: z.object({ id: z.string().min(1) }).nullable(),
  stateHistory: pageSchema,
});
const responseSchema = z.object({
  data: z.record(z.string(), z.unknown()).nullish(),
  errors: z
    .array(
      z.object({
        message: z.string(),
        path: z.array(z.union([z.string(), z.number()])).nullish(),
        extensions: z.object({ code: z.string().optional() }).optional(),
      }),
    )
    .optional(),
});
const fields = `id updatedAt state { id name } team { id } project { id }
  stateHistory(first: 50, after: $after) {
    nodes { id stateId startedAt endedAt }
    pageInfo { hasNextPage endCursor }
  }`;

export type LinearStateObservation = {
  issueId: string;
  issueUpdatedAt: string;
  spanId: string;
  startedAt: string;
  stateId: string;
  statusName: string;
  teamId: string | null;
  projectId: string | null;
};

export class LinearRateLimitedError extends Error {
  constructor() {
    super("Linear observation request was rate limited.");
    this.name = "LinearRateLimitedError";
  }
}

/** The issues, by field alias, that this key cannot read (deleted, or in a private team). */
class LinearIssuesNotFoundError extends Error {
  constructor(readonly aliases: string[]) {
    super("Linear issues were not found.");
    this.name = "LinearIssuesNotFoundError";
  }
}

// Linear names one unreadable issue per response, so finding many costs a request
// each. Remember them for a while instead of paying that on every 60-second sweep.
const unreadableIssueTtlMs = 10 * 60_000;
const unreadableIssues = new Map<string, number>();

function unreadableIssueKey(apiKey: string, issueId: string) {
  return createHash("sha256").update(`${apiKey}\0${issueId}`).digest("hex");
}

async function request(
  apiKey: string,
  query: string,
  variables: Record<string, unknown>,
  sleep?: (ms: number) => Promise<void>,
) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(LINEAR_GRAPHQL_ENDPOINT, {
      body: JSON.stringify({ query, variables }),
      headers: { Authorization: apiKey, "Content-Type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(LINEAR_REQUEST_TIMEOUT_MS),
    });
    const payload = response.status === 429 ? null : responseSchema.parse(await response.json());
    if (
      response.status === 429 ||
      payload?.errors?.some((error) => error.extensions?.code === "RATELIMITED")
    ) {
      if (!sleep || attempt >= 1) throw new LinearRateLimitedError();
      const seconds = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
      await sleep(
        Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 30_000) : 1_000,
      );
      continue;
    }
    const errors = payload?.errors ?? [];
    const unreadable = errors.flatMap(({ message, path }) =>
      message === "Entity not found: Issue" && path?.length === 1 ? [String(path[0])] : [],
    );
    if (errors.length > 0 && unreadable.length === errors.length) {
      throw new LinearIssuesNotFoundError([...new Set(unreadable)]);
    }
    if (!response.ok || payload?.errors?.length || !payload?.data) {
      throw new Error(
        `Linear observation request failed: ${payload?.errors?.map((error) => error.message).join("; ") ?? response.status}`,
      );
    }
    return payload.data;
  }
}

/** State-span identity survives unrelated edits and missed leave/return polls.
 * Paginate rather than assuming undocumented stateHistory ordering. A missing
 * or inconsistent open span fails closed and is retried on the next sweep.
 *
 * An issue the key cannot read is left out of the result. `Query.issue` is
 * non-null in Linear's schema, so one such issue fails the whole batch; the rest
 * is asked for again without it.
 */
export async function fetchLinearStateObservations(
  apiKey: string,
  issueIds: string[],
  sleep?: (ms: number) => Promise<void>,
): Promise<Map<string, LinearStateObservation>> {
  const result = new Map<string, LinearStateObservation>();
  const now = Date.now();
  for (const [key, expiresAt] of unreadableIssues) {
    if (expiresAt <= now) unreadableIssues.delete(key);
  }
  // issue(id:) accepts both UUIDs and human identifiers used by linked sessions.
  const remaining = new Map(
    issueIds
      .map((issueId, index): [string, string] => [`issue${index}`, issueId])
      .filter(([, issueId]) => !unreadableIssues.has(unreadableIssueKey(apiKey, issueId))),
  );
  let data: Record<string, unknown> | undefined;
  while (!data) {
    if (remaining.size === 0) return result;
    const aliases = [...remaining.keys()];
    const definitions = aliases.map((alias) => `$${alias.replace("issue", "id")}: String!`);
    const selections = aliases.map(
      (alias) => `${alias}: issue(id: $${alias.replace("issue", "id")}) { ${fields} }`,
    );
    try {
      data = await request(
        apiKey,
        `query IssueStateSpans(${definitions.join(", ")}, $after: String) { ${selections.join("\n")} }`,
        Object.fromEntries(
          [...remaining].map(([alias, issueId]) => [alias.replace("issue", "id"), issueId]),
        ),
        sleep,
      );
    } catch (error) {
      if (!(error instanceof LinearIssuesNotFoundError)) throw error;
      for (const alias of error.aliases) {
        const issueId = remaining.get(alias);
        // An unknown alias would repeat the same request forever.
        if (issueId === undefined) throw error;
        unreadableIssues.set(
          unreadableIssueKey(apiKey, issueId),
          Date.now() + unreadableIssueTtlMs,
        );
        remaining.delete(alias);
      }
    }
  }
  for (const [alias, issueId] of remaining) {
    const raw = data[alias];
    if (raw === null) continue;
    const initial = issueSchema.parse(raw);
    let page = initial.stateHistory;
    const cursors = new Set<string>();
    for (;;) {
      const open = page.nodes.filter((span) => span.endedAt === null);
      if (open.length > 0) {
        const span = open[0]!;
        if (
          open.length !== 1 ||
          span.stateId !== initial.state.id ||
          Date.parse(span.startedAt) > Date.parse(initial.updatedAt)
        ) {
          throw new Error(`Linear state history is inconsistent for ${issueId}`);
        }
        result.set(issueId, {
          issueId: initial.id,
          issueUpdatedAt: initial.updatedAt,
          spanId: span.id,
          startedAt: span.startedAt,
          stateId: span.stateId,
          statusName: initial.state.name,
          teamId: initial.team?.id ?? null,
          projectId: initial.project?.id ?? null,
        });
        break;
      }
      const cursor = page.pageInfo.endCursor;
      if (!page.pageInfo.hasNextPage || !cursor || cursors.has(cursor) || cursors.size >= 100) {
        throw new Error(`Linear current state span unavailable for ${issueId}`);
      }
      cursors.add(cursor);
      const nextData = await request(
        apiKey,
        `query IssueStateSpans($id: String!, $after: String) { issue(id: $id) { ${fields} } }`,
        { id: initial.id, after: cursor },
        sleep,
      );
      const next = issueSchema.parse(nextData.issue);
      if (
        next.id !== initial.id ||
        next.updatedAt !== initial.updatedAt ||
        next.state.id !== initial.state.id ||
        next.state.name !== initial.state.name ||
        next.team?.id !== initial.team?.id ||
        next.project?.id !== initial.project?.id
      ) {
        throw new Error(`Linear issue changed while reading state history for ${issueId}`);
      }
      page = next.stateHistory;
    }
  }
  return result;
}
