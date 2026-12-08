import "server-only";

import { z } from "zod";

import { fetchRefusingRedirects } from "@/lib/http/refuse-redirects";

import {
  CiEvidenceError,
  errorFromStatus,
  readBounded,
  sanitizeCiText,
} from "./ci-failure-evidence";
import { fullDatabaseIdSchema } from "./graphql-ids";

/**
 * Trusted GitHub writes for automated-review repair: a reply on a review
 * thread and, for a fixed thread, its resolution. Runs only in the worker
 * with a pull-request-write credential scoped to the pinned repository; the
 * agent never writes to GitHub.
 *
 * Reply text is fixed Wallie framing plus, for a declined thread, the
 * agent's reason. The reason is untrusted text: redacted again, bounded, put
 * in a plain-text code block (so no mention, link, image, or HTML renders),
 * with `@` and a leading bot-command sigil neutralized as well. Every reply
 * carries a hidden marker naming the disposition, so a retry finds an
 * earlier reply instead of posting a second one.
 */

export const REVIEW_REPLY_REASON_MAX_CHARS = 500;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

export type ReviewWriteErrorCode =
  | "github_rate_limited"
  | "github_access_denied"
  | "github_permission_missing"
  | "github_not_found"
  | "github_unavailable"
  | "github_invalid_response"
  | "github_request_aborted"
  | "github_redirect_rejected"
  | "github_actions_permission_missing"
  | "github_pagination_limit";

export class ReviewWriteError extends Error {
  constructor(readonly code: ReviewWriteErrorCode) {
    super("The review thread could not be updated on GitHub.");
    this.name = "ReviewWriteError";
  }
}

export function reviewReplyMarker(dispositionId: string): string {
  if (!/^[0-9a-f-]{36}$/.test(dispositionId)) throw new TypeError("Invalid disposition id.");
  return `<!-- wallie-review-thread:${dispositionId} -->`;
}

/** The reply Wallie posts on a thread. */
export function renderReviewThreadReply(input: {
  dispositionId: string;
  disposition: "fixed" | "declined";
  reason: string | null;
  commitSha: string;
  secrets?: readonly string[];
}): string {
  if (!/^[a-f0-9]{40}$/.test(input.commitSha)) throw new TypeError("Invalid commit.");
  const marker = reviewReplyMarker(input.dispositionId);
  if (input.disposition === "fixed")
    return `Wallie addressed this comment in commit ${input.commitSha}.\n\n${marker}`;
  const reason = Array.from(
    sanitizeCiText(input.reason ?? "", input.secrets ?? [])
      .replace(/\s+/g, " ")
      .trim()
      .replaceAll("`", "'")
      .replaceAll("@", "＠")
      .replaceAll("<", "＜")
      .replaceAll(">", "＞")
      // Bots read commands from the start of a raw line (`/approve`,
      // `!merge`), code block or not; the reason never starts with one.
      .replace(/^[/!]/, (sigil) => (sigil === "/" ? "／" : "！")),
  )
    .slice(0, REVIEW_REPLY_REASON_MAX_CHARS)
    .join("");
  return [
    `Wallie reviewed this comment on commit ${input.commitSha} and did not change the code. The agent's reason:`,
    "",
    "```text",
    reason || "No reason was given.",
    "```",
    "",
    marker,
  ].join("\n");
}

const threadSchema = z.object({
  data: z.object({
    node: z
      .object({
        id: z.string(),
        isResolved: z.boolean(),
        pullRequest: z.object({
          number: z.number().int().positive(),
          headRefOid: z.string(),
          repository: z.object({ databaseId: z.number().int().positive() }),
        }),
        comments: z.object({
          nodes: z.array(
            z
              .object({
                fullDatabaseId: fullDatabaseIdSchema,
                body: z.string(),
                author: z
                  .object({ __typename: z.string().max(40), login: z.string().max(200) })
                  .nullable(),
              })
              .transform(({ fullDatabaseId, ...comment }) => ({
                ...comment,
                databaseId: fullDatabaseId,
              })),
          ),
        }),
      })
      .nullable(),
  }),
});

const threadQuery = `query WallieReviewThread($id:ID!) {
  node(id:$id) { ... on PullRequestReviewThread { id isResolved
    pullRequest { number headRefOid repository { databaseId } }
    comments(last:50) { nodes { fullDatabaseId body author { __typename login } } }
  } }
}`;

const resolveMutation = `mutation WallieResolveReviewThread($id:ID!) {
  resolveReviewThread(input:{threadId:$id}) { thread { id isResolved } }
}`;

export type ReviewThreadState = {
  isResolved: boolean;
  prNumber: number;
  headSha: string;
  repositoryId: number;
  /** The id of Wallie's earlier reply for this disposition, if one exists. */
  existingReplyId: number | null;
  /**
   * Ids of the thread's newest comments not written by Wallie's App: a
   * reviewer's or a person's. One newer than the repair's watermark is a
   * comment the repair never saw.
   */
  reviewerCommentIds: number[];
};

/** Wallie's own comments: its App's Bot account (GraphQL omits the `[bot]` suffix). */
function isSelf(author: { __typename: string; login: string } | null, appSlug: string | null) {
  if (!appSlug || author?.__typename !== "Bot") return false;
  return author.login.toLowerCase().replace(/\[bot\]$/, "") === appSlug.toLowerCase();
}

type Client = {
  token: string;
  signal: AbortSignal;
  fetch?: typeof fetch;
};

async function call(client: Client, url: string, body: unknown): Promise<unknown> {
  const signal = AbortSignal.any([client.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  let response: Response;
  try {
    response = await fetchRefusingRedirects(
      url,
      {
        method: "POST",
        signal,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${client.token}`,
          "content-type": "application/json",
          "user-agent": "wallie-review-repair",
          "x-github-api-version": "2022-11-28",
        },
        body: JSON.stringify(body),
      },
      client.fetch,
    );
  } catch {
    throw new ReviewWriteError(
      client.signal.aborted ? "github_request_aborted" : "github_unavailable",
    );
  }
  try {
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw errorFromStatus(response);
    }
    const { text } = await readBounded(response, signal, MAX_RESPONSE_BYTES);
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof CiEvidenceError) throw new ReviewWriteError(error.code);
    throw new ReviewWriteError("github_invalid_response");
  }
}

/** GraphQL errors name the failure only in text; permission errors are told apart by type. */
function graphQlError(errors: unknown): ReviewWriteError {
  const list = Array.isArray(errors) ? errors : [];
  const types = list.map((error) =>
    error && typeof error === "object" && "type" in error ? String(error.type) : "",
  );
  if (types.includes("FORBIDDEN")) return new ReviewWriteError("github_permission_missing");
  if (types.includes("NOT_FOUND")) return new ReviewWriteError("github_not_found");
  if (types.includes("RATE_LIMITED")) return new ReviewWriteError("github_rate_limited");
  return new ReviewWriteError("github_unavailable");
}

export async function readReviewThreadState(
  client: Client & {
    threadId: string;
    dispositionId: string;
    /** Wallie's App slug; without it no comment counts as Wallie's. */
    appSlug: string | null;
  },
): Promise<ReviewThreadState | null> {
  const json = await call(client, "https://api.github.com/graphql", {
    query: threadQuery,
    variables: { id: client.threadId },
  });
  const errors = (json as { errors?: unknown })?.errors;
  if (Array.isArray(errors) && errors.length) {
    const error = graphQlError(errors);
    if (error.code === "github_not_found") return null;
    throw error;
  }
  const parsed = threadSchema.safeParse(json);
  if (!parsed.success) throw new ReviewWriteError("github_invalid_response");
  const node = parsed.data.data.node;
  if (!node || node.id !== client.threadId) return null;
  const marker = reviewReplyMarker(client.dispositionId);
  // Anyone can post the marker text; only Wallie's App's comment is its reply.
  // Without the App's slug, a marked comment still counts (it can only stop
  // a duplicate reply) but every comment counts as a reviewer's.
  const existing = node.comments.nodes.find(
    (comment) =>
      comment.databaseId !== null &&
      comment.body.includes(marker) &&
      (client.appSlug === null || isSelf(comment.author, client.appSlug)),
  );
  return {
    isResolved: node.isResolved,
    prNumber: node.pullRequest.number,
    headSha: node.pullRequest.headRefOid,
    repositoryId: node.pullRequest.repository.databaseId,
    existingReplyId: existing?.databaseId ?? null,
    reviewerCommentIds: node.comments.nodes.flatMap((comment) =>
      comment.databaseId !== null && !isSelf(comment.author, client.appSlug)
        ? [comment.databaseId]
        : [],
    ),
  };
}

export async function replyToReviewThread(
  client: Client & {
    repositoryFullName: string;
    prNumber: number;
    rootCommentId: number;
    body: string;
  },
): Promise<number> {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(client.repositoryFullName);
  if (!match || [match[1], match[2]].some((part) => part === "." || part === ".."))
    throw new ReviewWriteError("github_invalid_response");
  if (!Number.isSafeInteger(client.prNumber) || !Number.isSafeInteger(client.rootCommentId))
    throw new ReviewWriteError("github_invalid_response");
  const url = `https://api.github.com/repos/${encodeURIComponent(match[1])}/${encodeURIComponent(match[2])}/pulls/${client.prNumber}/comments/${client.rootCommentId}/replies`;
  const json = await call(client, url, { body: client.body });
  const parsed = z.object({ id: z.number().int().positive().safe() }).safeParse(json);
  if (!parsed.success) throw new ReviewWriteError("github_invalid_response");
  return parsed.data.id;
}

export async function resolveReviewThread(client: Client & { threadId: string }): Promise<void> {
  const json = await call(client, "https://api.github.com/graphql", {
    query: resolveMutation,
    variables: { id: client.threadId },
  });
  const errors = (json as { errors?: unknown })?.errors;
  if (Array.isArray(errors) && errors.length) throw graphQlError(errors);
  const parsed = z
    .object({
      data: z.object({
        resolveReviewThread: z.object({ thread: z.object({ isResolved: z.boolean() }) }),
      }),
    })
    .safeParse(json);
  if (!parsed.success || !parsed.data.data.resolveReviewThread.thread.isResolved)
    throw new ReviewWriteError("github_invalid_response");
}
