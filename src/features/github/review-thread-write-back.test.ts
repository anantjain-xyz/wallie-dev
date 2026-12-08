import { describe, expect, it, vi } from "vitest";

import { readReviewThreadState, reviewReplyMarker } from "./review-thread-write-back";

const dispositionId = "11111111-1111-4111-8111-111111111111";
const comment = (databaseId: number, login: string, type = "Bot", body = "Text.") => ({
  databaseId,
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
});
