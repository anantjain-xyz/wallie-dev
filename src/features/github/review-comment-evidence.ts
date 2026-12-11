import "server-only";

import { z } from "zod";

import { fetchRefusingRedirects } from "@/lib/http/refuse-redirects";

import {
  CiEvidenceError,
  clipHead,
  errorFromStatus,
  readBounded,
  sanitizeCiText,
  sanitizeLabel,
  TRUNCATION_MARKER,
} from "./ci-failure-evidence";
import { fullDatabaseIdSchema } from "./graphql-ids";

/**
 * Trusted-side collection of automated-reviewer thread text for one repair.
 *
 * The hold reconciler picks the threads from the stored observation (which
 * carries identities and authors, never text); this reads their comments
 * with the worker's read-only installation credential. Everything GitHub
 * returns is untrusted: bounded, stripped of control characters, redacted,
 * and only ever rendered into a prompt through `untrustedPromptValue`.
 * Collection never throws for provider trouble; it records a fixed error
 * code and the evidence degrades to thread locations only.
 */

export const REVIEW_COMMENT_EVIDENCE_LIMITS = {
  maxCommentsPerThread: 20,
  /**
   * The newest comments read per thread, besides the root. A long thread's
   * newest comments are the ones that reopen it, so the repair always gets
   * them; the middle of the discussion is what is left out.
   */
  maxRecentComments: 19,
  maxCommentChars: 4_000,
  /** Total untrusted comment text across every thread. */
  maxTotalChars: 12_000,
  /** Serialized `reviewComments` evidence. */
  maxEvidenceBytes: 20_000,
  maxResponseBytes: 2 * 1024 * 1024,
  requestTimeoutMs: 15_000,
} as const;

/** One thread a repair receives; `key` is Wallie's short name for it (t1, t2, ...). */
export type ReviewThreadRef = {
  key: string;
  threadId: string;
  rootCommentId: number;
  /** Newest non-Wallie comment id the repair saw: the addressed watermark. */
  lastCommentId: number;
  path: string | null;
  line: number | null;
  outdated: boolean;
};

export type ReviewEvidenceComment = {
  author: string | null;
  authorType: "Bot" | "User" | "Other";
  /** Written by Wallie's own App (an earlier reply). */
  self: boolean;
  createdAt: string;
  body: string;
  truncated: boolean;
  /** GitHub's comment id; bounds the watermark to what the repair received. */
  commentId: number | null;
};

export type ReviewEvidenceThread = {
  key: string;
  path: string | null;
  line: number | null;
  outdated: boolean;
  comments: ReviewEvidenceComment[];
  /** Comments not included (beyond the per-thread cap). */
  omittedComments: number;
  truncated: boolean;
};

export type ReviewCommentEvidence = {
  version: 1;
  threads: ReviewEvidenceThread[];
  truncated: boolean;
  /** Fixed codes for requests that failed; never provider text. */
  errors: string[];
};

const commentSchema = z
  .object({
    fullDatabaseId: fullDatabaseIdSchema,
    body: z.string(),
    createdAt: z.string().max(40),
    author: z.object({ __typename: z.string().max(40), login: z.string().max(200) }).nullable(),
  })
  .transform(({ fullDatabaseId, ...comment }) => ({ ...comment, databaseId: fullDatabaseId }));
const threadNodeSchema = z.object({
  id: z.string().min(1).max(200),
  root: z.object({ nodes: z.array(commentSchema).max(1) }),
  recent: z.object({
    totalCount: z.number().int().nonnegative(),
    nodes: z.array(commentSchema).max(REVIEW_COMMENT_EVIDENCE_LIMITS.maxRecentComments),
  }),
});
const responseSchema = z.object({
  data: z
    // Each node is parsed once, below: the comment schema renames a field,
    // so a parsed node does not parse again.
    .object({ nodes: z.array(z.unknown()) })
    .nullable(),
  errors: z.array(z.unknown()).optional(),
});

const threadQuery = `query ReviewThreads($ids:[ID!]!) {
  nodes(ids:$ids) { ... on PullRequestReviewThread { id
    root: comments(first:1) { nodes { fullDatabaseId body createdAt author { __typename login } } }
    recent: comments(last:${REVIEW_COMMENT_EVIDENCE_LIMITS.maxRecentComments}) { totalCount
      nodes { fullDatabaseId body createdAt author { __typename login } } }
  } }
}`;

/** The root comment and the newest ones, in thread order, without repeats. */
function threadComments(node: z.infer<typeof threadNodeSchema>) {
  const recent = node.recent.nodes;
  const root = node.root.nodes[0];
  if (!root || node.recent.totalCount <= recent.length) return recent;
  return [root, ...recent];
}

/**
 * The newest comment id, not written by Wallie, whose text the repair
 * received (a comment cut to nothing was not received). A disposition's
 * watermark never goes past it, so a reviewer comment the agent never saw
 * can never count as addressed.
 */
export function suppliedReviewerCommentId(thread: ReviewEvidenceThread): number | null {
  let newest: number | null = null;
  for (const comment of thread.comments) {
    if (comment.self || comment.commentId === null) continue;
    if (!comment.body.replace(TRUNCATION_MARKER, "").trim()) continue;
    if (newest === null || comment.commentId > newest) newest = comment.commentId;
  }
  return newest;
}

function locationOnly(thread: ReviewThreadRef): ReviewEvidenceThread {
  return {
    key: thread.key,
    path: thread.path,
    line: thread.line,
    outdated: thread.outdated,
    comments: [],
    omittedComments: 0,
    truncated: false,
  };
}

/** Evidence made only of the threads' locations. */
export function fallbackReviewCommentEvidence(
  threads: readonly ReviewThreadRef[],
  errors: string[],
): ReviewCommentEvidence {
  return { version: 1, threads: threads.map(locationOnly), truncated: false, errors };
}

const encodedLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Shorten the longest comment bodies until the evidence fits its byte budget. */
export function fitReviewCommentEvidence(evidence: ReviewCommentEvidence): ReviewCommentEvidence {
  let fitted = evidence;
  for (let round = 0; round < 64; round++) {
    if (encodedLength(fitted) <= REVIEW_COMMENT_EVIDENCE_LIMITS.maxEvidenceBytes) return fitted;
    let longest: { thread: number; comment: number; length: number } | null = null;
    fitted.threads.forEach((thread, threadIndex) =>
      thread.comments.forEach((comment, commentIndex) => {
        if (!longest || comment.body.length > longest.length)
          longest = { thread: threadIndex, comment: commentIndex, length: comment.body.length };
      }),
    );
    const target = longest as { thread: number; comment: number; length: number } | null;
    if (!target || target.length <= TRUNCATION_MARKER.length + 1) break;
    const next = Math.floor(target.length / 2);
    fitted = {
      ...fitted,
      truncated: true,
      threads: fitted.threads.map((thread, threadIndex) =>
        threadIndex !== target.thread
          ? thread
          : {
              ...thread,
              truncated: true,
              comments: thread.comments.map((comment, commentIndex) =>
                commentIndex !== target.comment
                  ? comment
                  : { ...comment, body: clipHead(comment.body, next).text, truncated: true },
              ),
            },
      ),
    };
  }
  return encodedLength(fitted) <= REVIEW_COMMENT_EVIDENCE_LIMITS.maxEvidenceBytes
    ? fitted
    : {
        ...fitted,
        truncated: true,
        threads: fitted.threads.map((thread) => ({
          ...thread,
          comments: [],
          omittedComments: thread.omittedComments + thread.comments.length,
          truncated: true,
        })),
      };
}

/** Wallie's own comments: its App's Bot account (GraphQL omits the `[bot]` suffix). */
function isSelf(author: z.infer<typeof commentSchema>["author"], appSlug: string | null) {
  if (!appSlug || author?.__typename !== "Bot") return false;
  return author.login.toLowerCase().replace(/\[bot\]$/, "") === appSlug.toLowerCase();
}

export async function collectReviewCommentEvidence(input: {
  token: string;
  threads: readonly ReviewThreadRef[];
  appSlug: string | null;
  signal: AbortSignal;
  fetch?: typeof fetch;
}): Promise<ReviewCommentEvidence> {
  const limits = REVIEW_COMMENT_EVIDENCE_LIMITS;
  const secrets = [input.token];
  if (!input.threads.length) return fallbackReviewCommentEvidence([], []);
  try {
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(limits.requestTimeoutMs)]);
    const response = await fetchRefusingRedirects(
      "https://api.github.com/graphql",
      {
        method: "POST",
        signal,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${input.token}`,
          "content-type": "application/json",
          "user-agent": "wallie-review-repair",
        },
        body: JSON.stringify({
          query: threadQuery,
          variables: { ids: input.threads.map((thread) => thread.threadId) },
        }),
      },
      input.fetch,
    );
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw errorFromStatus(response);
    }
    const { text } = await readBounded(response, signal, limits.maxResponseBytes);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new CiEvidenceError("github_invalid_response");
    }
    const parsed = responseSchema.safeParse(json);
    if (!parsed.success || !parsed.data.data) throw new CiEvidenceError("github_invalid_response");
    const nodes = new Map<string, z.infer<typeof threadNodeSchema>>();
    for (const node of parsed.data.data.nodes) {
      const thread = threadNodeSchema.safeParse(node);
      if (thread.success) nodes.set(thread.data.id, thread.data);
    }
    const errors = new Set<string>();
    if (parsed.data.errors?.length) errors.add("github_unavailable");
    let remaining: number = limits.maxTotalChars;
    let truncated = false;
    const threads = input.threads.map((ref): ReviewEvidenceThread => {
      const node = nodes.get(ref.threadId);
      if (!node) {
        errors.add("github_not_found");
        return locationOnly(ref);
      }
      const read = threadComments(node);
      let threadTruncated = node.recent.totalCount > read.length;
      // The text budget goes to the newest comments first.
      const comments = read
        .slice()
        .reverse()
        .map((comment): ReviewEvidenceComment => {
          const clean = sanitizeCiText(comment.body, secrets).trim();
          const clipped = clipHead(clean, Math.min(limits.maxCommentChars, Math.max(remaining, 0)));
          remaining -= clipped.text.length;
          if (clipped.truncated) threadTruncated = true;
          const type = comment.author?.__typename;
          return {
            author: comment.author
              ? sanitizeLabel(comment.author.login, 100, secrets) || null
              : null,
            authorType: type === "Bot" ? "Bot" : type === "User" ? "User" : "Other",
            self: isSelf(comment.author, input.appSlug),
            createdAt: sanitizeLabel(comment.createdAt, 40),
            body: clipped.text,
            truncated: clipped.truncated,
            commentId: comment.databaseId,
          };
        })
        .reverse();
      if (threadTruncated) truncated = true;
      return {
        ...locationOnly(ref),
        comments,
        omittedComments: Math.max(node.recent.totalCount - comments.length, 0),
        truncated: threadTruncated,
      };
    });
    return fitReviewCommentEvidence({
      version: 1,
      threads,
      truncated,
      errors: [...errors].sort(),
    });
  } catch (error) {
    const code =
      error instanceof CiEvidenceError
        ? error.code
        : input.signal.aborted
          ? "github_request_aborted"
          : "github_unavailable";
    return fallbackReviewCommentEvidence(input.threads, [code]);
  }
}

const fence = (text: string) => text.replaceAll("```", "'''");

export type RenderedReviewCommentEvidence = {
  text: string;
  /**
   * Per thread key, the newest comment id not written by Wallie whose whole
   * text is in `text`; null when none is. A watermark never goes past it.
   */
  received: ReadonlyMap<string, number | null>;
};

const authorLabel = (comment: ReviewEvidenceComment) =>
  comment.self
    ? "Wallie (an earlier reply)"
    : `${comment.author ?? "unknown"} (${comment.authorType === "Bot" ? "bot" : comment.authorType === "User" ? "person" : "account"})`;

/**
 * Plain markdown rendering of the threads within `maxChars`, and which
 * comments it carries. Comments are kept or left out whole (never cut by
 * the final size cap), so the agent sees exactly the comments `received`
 * names. The text is untrusted data (it embeds reviewer text) and only ever
 * enters a prompt through `untrustedPromptValue`.
 */
export function renderReviewCommentEvidenceWithCoverage(
  evidence: ReviewCommentEvidence,
  headSha: string,
  maxChars = 14_000,
): RenderedReviewCommentEvidence {
  const footer: string[] = [];
  if (evidence.errors.length)
    footer.push(`Some review comments could not be read (${evidence.errors.join(", ")}).`);
  const cutNotice = `Some review text was truncated to fit; ${TRUNCATION_MARKER} marks each cut.`;
  const budget =
    maxChars - footer.reduce((total, line) => total + line.length + 1, 0) - cutNotice.length - 1;
  const lines: string[] = [`Automated review threads on commit ${headSha}`, ""];
  let length = lines.join("\n").length;
  const add = (block: string[]) => {
    const extra = block.reduce((total, line) => total + line.length + 1, 0);
    if (length + extra > budget) return false;
    lines.push(...block);
    length += extra;
    return true;
  };
  const received = new Map<string, number | null>();
  let cut = false;
  for (const thread of evidence.threads) {
    received.set(thread.key, null);
    const location = thread.path
      ? `${thread.path}${thread.line ? `:${thread.line}` : ""}`
      : "(no file location)";
    if (!add([`## Thread ${thread.key}: ${location}${thread.outdated ? " (outdated)" : ""}`])) {
      cut = true;
      continue;
    }
    if (!thread.comments.length && !add(["Comment text could not be read."])) cut = true;
    let shown = 0;
    let newest: number | null = null;
    for (const comment of thread.comments) {
      if (
        !add([
          `- ${authorLabel(comment)} at ${comment.createdAt}:`,
          "```text",
          fence(comment.body),
          "```",
        ])
      ) {
        cut = true;
        continue;
      }
      shown++;
      if (
        !comment.self &&
        comment.commentId !== null &&
        comment.body.replace(TRUNCATION_MARKER, "").trim() &&
        (newest === null || comment.commentId > newest)
      )
        newest = comment.commentId;
    }
    const omitted = thread.omittedComments + thread.comments.length - shown;
    if (omitted && !add([`(${omitted} more comments not shown)`])) cut = true;
    if ((thread.truncated || shown < thread.comments.length) && !add([TRUNCATION_MARKER]))
      cut = true;
    add([""]);
    received.set(thread.key, newest);
  }
  if (evidence.truncated || cut) footer.push(cutNotice);
  const text = [...lines, ...footer].join("\n").trim();
  if (text.length <= maxChars) return { text, received };
  // Only a cap too small for the heading gets here: no comment is received.
  return {
    text: clipHead(text, maxChars).text,
    received: new Map(evidence.threads.map((thread) => [thread.key, null])),
  };
}

/** The rendered text alone; see `renderReviewCommentEvidenceWithCoverage`. */
export function renderReviewCommentEvidence(
  evidence: ReviewCommentEvidence,
  headSha: string,
  maxChars = 14_000,
): string {
  return renderReviewCommentEvidenceWithCoverage(evidence, headSha, maxChars).text;
}
