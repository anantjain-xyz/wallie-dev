import { describe, expect, it, vi } from "vitest";

import {
  collectReviewCommentEvidence,
  fallbackReviewCommentEvidence,
  fitReviewCommentEvidence,
  REVIEW_COMMENT_EVIDENCE_LIMITS,
  renderReviewCommentEvidenceWithCoverage,
  type ReviewThreadRef,
} from "./review-comment-evidence";

const head = "a".repeat(40);
const ref: ReviewThreadRef = {
  key: "t1",
  threadId: "PRRT_1",
  rootCommentId: 10,
  lastCommentId: 10,
  path: "src/a.ts",
  line: 3,
  outdated: false,
};

function respond(body: unknown, status = 200) {
  return vi.fn(async () => Response.json(body, { status }));
}

/** A thread node as GitHub returns it: the root comment and the newest comments. */
const node = (comments: unknown[], totalCount = comments.length) => ({
  id: "PRRT_1",
  root: { nodes: comments.slice(0, 1) },
  recent: {
    totalCount,
    nodes:
      totalCount <= REVIEW_COMMENT_EVIDENCE_LIMITS.maxRecentComments
        ? comments
        : comments.slice(1).slice(-REVIEW_COMMENT_EVIDENCE_LIMITS.maxRecentComments),
  },
});
const comment = (body: string, login = "reviewbot", type = "Bot", databaseId = 10) => ({
  fullDatabaseId: String(databaseId),
  body,
  createdAt: "2026-12-08T00:00:00Z",
  author: { __typename: type, login },
});

describe("review comment evidence", () => {
  it("reads thread comments with the token, sanitized and redacted, marking Wallie's replies", async () => {
    const fetch = respond({
      data: {
        nodes: [
          node([
            comment("Use a constant.‮\u0007 token=ghs_private-app-token-value"),
            comment("Answered.", "wallie"),
          ]),
        ],
      },
    });
    const evidence = await collectReviewCommentEvidence({
      token: "ghs_private-app-token-value",
      threads: [ref],
      appSlug: "wallie",
      signal: new AbortController().signal,
      fetch: fetch as never,
    });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.redirect).toBe("manual");
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer ghs_private-app-token-value",
    );
    expect(JSON.parse(String(init.body)).variables).toEqual({ ids: ["PRRT_1"] });
    expect(evidence.errors).toEqual([]);
    expect(evidence.threads[0]).toMatchObject({
      key: "t1",
      path: "src/a.ts",
      comments: [
        { author: "reviewbot", authorType: "Bot", self: false },
        { author: "wallie", self: true, body: "Answered." },
      ],
    });
    expect(JSON.stringify(evidence)).not.toContain("ghs_private-app-token-value");
    expect(evidence.threads[0].comments[0].body).not.toMatch(/[‮\u0007]/);
  });

  it("bounds every comment and the total text", async () => {
    const long = "x".repeat(REVIEW_COMMENT_EVIDENCE_LIMITS.maxCommentChars * 2);
    const fetch = respond({
      data: { nodes: [node([comment(long), comment(long), comment(long), comment(long)], 30)] },
    });
    const evidence = await collectReviewCommentEvidence({
      token: "t",
      threads: [ref],
      appSlug: null,
      signal: new AbortController().signal,
      fetch: fetch as never,
    });
    const total = evidence.threads[0].comments.reduce((sum, item) => sum + item.body.length, 0);
    expect(total).toBeLessThanOrEqual(REVIEW_COMMENT_EVIDENCE_LIMITS.maxTotalChars + 100);
    expect(evidence.truncated).toBe(true);
    expect(evidence.threads[0].omittedComments).toBe(26);
    expect(new TextEncoder().encode(JSON.stringify(evidence)).length).toBeLessThanOrEqual(
      REVIEW_COMMENT_EVIDENCE_LIMITS.maxEvidenceBytes,
    );
  });

  it("gives the repair the root and the newest comments of a long thread", async () => {
    const comments = Array.from({ length: 30 }, (_, index) =>
      comment(`Comment ${index + 1}`, "reviewbot", "Bot", 100 + index),
    );
    const fetch = respond({ data: { nodes: [node(comments)] } });
    const evidence = await collectReviewCommentEvidence({
      token: "t",
      threads: [{ ...ref, rootCommentId: 100, lastCommentId: 129 }],
      appSlug: null,
      signal: new AbortController().signal,
      fetch: fetch as never,
    });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).query).toMatch(/comments\(last:\d+\)/);
    const supplied = evidence.threads[0].comments;
    expect(supplied[0]).toMatchObject({ body: "Comment 1", commentId: 100 });
    expect(supplied.at(-1)).toMatchObject({ body: "Comment 30", commentId: 129 });
    expect(evidence.threads[0].omittedComments).toBe(30 - supplied.length);
    expect(renderReviewCommentEvidenceWithCoverage(evidence, head).received.get("t1")).toBe(129);
  });

  it("counts only reviewer comments whose text the repair received", () => {
    const evidence = fallbackReviewCommentEvidence([ref], []);
    const received = () =>
      renderReviewCommentEvidenceWithCoverage(evidence, head).received.get("t1");
    const base = {
      author: "reviewbot",
      authorType: "Bot" as const,
      createdAt: "2026-12-08T00:00:00Z",
      truncated: false,
    };
    expect(received()).toBeNull();
    evidence.threads[0].comments = [
      { ...base, self: false, commentId: 10, body: "Use a constant." },
      { ...base, self: false, commentId: 11, body: "\n[truncated]", truncated: true },
      { ...base, self: true, commentId: 12, body: "Answered." },
      { ...base, self: false, commentId: null, body: "No id." },
    ];
    expect(received()).toBe(10);
  });

  it("degrades to thread locations with a fixed code on GitHub errors", async () => {
    for (const [fetch, code] of [
      [respond({ message: "private" }, 403), "github_access_denied"],
      [respond({ message: "private" }, 502), "github_unavailable"],
      [respond({ data: null }), "github_invalid_response"],
      [respond({ data: { nodes: [null] } }), "github_not_found"],
      [
        vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://x" } })),
        "github_unavailable",
      ],
    ] as const) {
      const evidence = await collectReviewCommentEvidence({
        token: "t",
        threads: [ref],
        appSlug: null,
        signal: new AbortController().signal,
        fetch: fetch as never,
      });
      expect(evidence.errors).toEqual([code]);
      expect(evidence.threads).toEqual([expect.objectContaining({ key: "t1", comments: [] })]);
      expect(JSON.stringify(evidence)).not.toContain("private");
    }
  });

  it("fits oversized evidence by shortening the longest comments", () => {
    const big = fallbackReviewCommentEvidence([ref], []);
    big.threads[0].comments = Array.from({ length: 10 }, () => ({
      author: "bot",
      authorType: "Bot" as const,
      self: false,
      createdAt: "2026-12-08T00:00:00Z",
      body: "é".repeat(4000),
      truncated: false,
      commentId: 10,
    }));
    const fitted = fitReviewCommentEvidence(big);
    expect(new TextEncoder().encode(JSON.stringify(fitted)).length).toBeLessThanOrEqual(
      REVIEW_COMMENT_EVIDENCE_LIMITS.maxEvidenceBytes,
    );
    expect(fitted.truncated).toBe(true);
  });

  it("renders thread keys and fenced comment text within the cap", () => {
    const evidence = fallbackReviewCommentEvidence(
      [{ ...ref, outdated: true }],
      ["github_rate_limited"],
    );
    evidence.threads[0].comments = [
      {
        author: "reviewbot",
        authorType: "Bot",
        self: false,
        createdAt: "2026-12-08T00:00:00Z",
        body: "```\nbreak out\n```",
        truncated: false,
        commentId: 10,
      },
    ];
    const rendered = renderReviewCommentEvidenceWithCoverage(evidence, head, 2_000).text;
    expect(rendered).toContain(`Automated review threads on commit ${head}`);
    expect(rendered).toContain("## Thread t1: src/a.ts:3 (outdated)");
    expect(rendered).toContain("'''\nbreak out\n'''");
    expect(rendered).toContain("could not be read (github_rate_limited)");
    expect(
      renderReviewCommentEvidenceWithCoverage(evidence, head, 50).text.length,
    ).toBeLessThanOrEqual(50);
  });
});
