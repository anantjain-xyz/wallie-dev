import { describe, expect, it, vi } from "vitest";

import { readReviewThreadState, reviewReplyMarker } from "./review-thread-write-back";

const dispositionId = "11111111-1111-4111-8111-111111111111";
const comment = (databaseId: number, login: string, type = "Bot", body = "Text.") => ({
  fullDatabaseId: String(databaseId),
  body,
  author: { __typename: type, login },
});

function respond(comments: unknown[]) {
  return vi.fn(async () =>
    Response.json({
      data: {
        node: {
          id: "PRRT_1",
          isResolved: false,
          pullRequest: { number: 7, headRefOid: "c".repeat(40), repository: { databaseId: 42 } },
          comments: { nodes: comments },
        },
      },
    }),
  );
}

async function read(comments: unknown[], appSlug: string | null = "wallie") {
  return readReviewThreadState({
    token: "t",
    signal: new AbortController().signal,
    fetch: respond(comments) as never,
    threadId: "PRRT_1",
    dispositionId,
    appSlug,
  });
}

describe("review thread state", () => {
  it("lists every comment id not written by Wallie's App", async () => {
    const state = await read([
      comment(10, "reviewbot"),
      comment(11, "wallie"),
      comment(12, "octocat", "User"),
      comment(13, "wallie", "User"),
    ]);
    expect(state?.reviewerCommentIds).toEqual([10, 12, 13]);
  });

  it("finds Wallie's earlier reply only when Wallie's App wrote it", async () => {
    const marker = reviewReplyMarker(dispositionId);
    const forged = await read([comment(10, "reviewbot"), comment(11, "otherbot", "Bot", marker)]);
    expect(forged?.existingReplyId).toBeNull();
    expect(forged?.reviewerCommentIds).toEqual([10, 11]);
    const own = await read([comment(10, "reviewbot"), comment(11, "wallie", "Bot", marker)]);
    expect(own?.existingReplyId).toBe(11);
  });

  it("reads 64-bit comment ids and skips a comment without a usable one", async () => {
    const fetch = respond([
      comment(4837082885, "reviewbot"),
      { ...comment(1, "reviewbot"), fullDatabaseId: null },
      { ...comment(1, "reviewbot"), fullDatabaseId: "not-a-number" },
    ]);
    const state = await readReviewThreadState({
      token: "t",
      signal: new AbortController().signal,
      fetch: fetch as never,
      threadId: "PRRT_1",
      dispositionId,
      appSlug: "wallie",
    });
    expect(state?.reviewerCommentIds).toEqual([4837082885]);
    const calls = fetch.mock.calls as unknown as [unknown, { body: string }][];
    const query = JSON.parse(calls[0][1].body).query as string;
    expect(query).toContain("nodes { fullDatabaseId body");
  });
});
