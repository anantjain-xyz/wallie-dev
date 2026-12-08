import { describe, expect, it, vi } from "vitest";

import {
  collectReviewCommentEvidence,
  fallbackReviewCommentEvidence,
  fitReviewCommentEvidence,
  REVIEW_COMMENT_EVIDENCE_LIMITS,
  renderReviewCommentEvidence,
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

const node = (comments: unknown[], totalCount = comments.length) => ({
  id: "PRRT_1",
  comments: { totalCount, nodes: comments },
});
const comment = (body: string, login = "reviewbot", type = "Bot") => ({
  databaseId: 10,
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
      },
    ];
    const rendered = renderReviewCommentEvidence(evidence, head, 2_000);
    expect(rendered).toContain(`Automated review threads on commit ${head}`);
    expect(rendered).toContain("## Thread t1: src/a.ts:3 (outdated)");
    expect(rendered).toContain("'''\nbreak out\n'''");
    expect(rendered).toContain("could not be read (github_rate_limited)");
    expect(renderReviewCommentEvidence(evidence, head, 50).length).toBeLessThanOrEqual(50);
  });
});
