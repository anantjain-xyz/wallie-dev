import { richReviewSource } from "../src/app/dev/interaction-motion/review-fixtures";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";

import { z } from "zod";
import { createArtifactSourceAnchor } from "../src/features/sessions/review/source-anchor";
import { expectDropdownValue, selectDropdownOption } from "./helpers/select";
import type {
  ArtifactReviewComment,
  ArtifactReviewThread,
  ReviewThreadListPayload,
} from "../src/features/sessions/review/types";

type SessionState = "editable" | "approved" | "archived";

test("selection opens the real composer before Comments has ever opened", async ({ page }) => {
  await page.route("**/api/sessions/preview/reviews?*", (route) =>
    route.fulfill({ json: reviewSnapshot("editable") }),
  );
  await page.goto("/dev/interaction-motion?reviewState=editable");
  await expect(page.getByRole("button", { name: "Comments", exact: true })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await selectPassage(page, "pointerup");
  const action = page.getByRole("button", { name: "Add comment on selected text" });
  await expect(action).toBeEnabled();
  await action.click();
  await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toBeFocused();
  await expect(page.locator("blockquote")).toHaveText("Version 1 is ready for review.");
});

test("keyboard users can focus the selection action after the native selection clears", async ({
  page,
}) => {
  await page.route("**/api/sessions/preview/reviews?*", (route) =>
    route.fulfill({ json: reviewSnapshot("editable") }),
  );
  await page.goto("/dev/interaction-motion?reviewState=editable");
  await selectPassage(page, "keyup");
  const action = page.getByRole("button", { name: "Add comment on selected text" });
  await expect(action).toBeEnabled();
  await action.focus();
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await expect(action).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toBeFocused();
});

test("whole paragraphs with rendered source spans offer a selection action", async ({ page }) => {
  await page.route("**/api/sessions/preview/reviews?*", (route) =>
    route.fulfill({ json: reviewSnapshot("editable") }),
  );
  await page.goto("/dev/interaction-motion?reviewState=editable");
  await selectPassage(page, "pointerup");
  const action = page.getByRole("button", { name: "Add comment on selected text" });
  await expect(action).toBeEnabled();
  await action.click();
  await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toBeFocused();
});

function reviewSnapshot(state: SessionState) {
  return {
    reviewRevision: 0,
    submittedThreadRevisions: {},
    threads: [],
    nextCursor: null,
    counts: { total: 0, open: 0, blocking: 0 },
    viewer: {
      memberId: "22222222-2222-4222-8222-222222222222",
      canReview: false,
      readOnlyReason: state === "editable" ? null : state,
    },
  };
}

async function openFixture(page: Page, state: SessionState) {
  await page.goto(`/dev/interaction-motion?reviewState=${state}`);
  await expect(
    page.getByText(
      `Session fixture: ${state === "editable" ? "Editable" : "Approved"} · ${state === "archived" ? "Archived" : "Unarchived"}`,
    ),
  ).toBeVisible();
  const comments = page.getByRole("button", { name: "Comments", exact: true });
  await comments.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Close comments" })).toBeVisible();
  return comments;
}

async function capture(page: Page, name: string) {
  await mkdir(".wallie/screenshots", { recursive: true });
  await page.screenshot({ path: `.wallie/screenshots/${name}.png`, fullPage: true });
}

async function selectPassage(page: Page, event: "keyup" | "pointerup") {
  const passage = page
    .locator("p")
    .filter({ has: page.locator("[data-ts]") })
    .first();
  await passage.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await passage.dispatchEvent(event, event === "keyup" ? { key: "Shift" } : {});
}

async function expectNoAuthoring(page: Page, loading = false) {
  const add = page.getByRole("button", { name: "Add comment", exact: true });
  if (await add.count()) await expect(add).toBeDisabled();
  await selectPassage(page, "keyup");
  await selectPassage(page, "pointerup");
  const selectionAction = page.getByRole("button", { name: "Add comment on selected text" });
  if (loading) {
    await expect(selectionAction).toBeDisabled();
    await expect(selectionAction).toHaveAccessibleDescription("Checking comment permissions…");
  } else {
    await expect(selectionAction).toHaveCount(0);
  }
  await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toHaveCount(0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
}

for (const width of [1440, 390]) {
  for (const state of ["approved", "archived"] satisfies SessionState[]) {
    test(`${state} comments use the real read-only reason at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.route("**/api/sessions/preview/reviews?*", (route) =>
        route.fulfill({ json: reviewSnapshot(state) }),
      );
      const opener = await openFixture(page, state);
      const notice = `Comments are read-only in this ${state === "approved" ? "completed" : "archived"} session.`;
      await expect(page.getByText("0 open · 0 blocking requests")).toBeVisible();
      await expect(page.getByText(notice, { exact: true })).toHaveCount(2);
      await expect(page.getByText(notice).first()).toBeVisible();
      if (state === "approved") {
        await expect(
          page.getByText("Comments are read-only in this archived session."),
        ).toHaveCount(0);
      }
      await expectNoAuthoring(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await capture(page, `${width === 1440 ? "01" : "03"}-${state}-${width}`);
      await page.getByRole("button", { name: "Close comments" }).click();
      await expect(opener).toBeFocused();
    });
  }
}

for (const width of [1440, 390]) {
  test(`selection comments retain drafts across panel visibility changes at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/api/sessions/preview/reviews?*", (route) =>
      route.fulfill({ json: reviewSnapshot("editable") }),
    );
    await page.goto("/dev/interaction-motion?reviewState=editable");
    const opener = page.getByRole("button", { name: "Comments", exact: true });
    await expect(opener).toHaveAttribute("aria-expanded", "false");
    await selectPassage(page, "pointerup");
    const action = page.getByRole("button", { name: "Add comment on selected text" });
    await expect(action).toBeEnabled();
    await capture(page, `selection-action-${width}`);
    await action.click();
    const composer = page.getByRole("textbox", { name: "Comment", exact: true });
    await expect(composer).toBeFocused();
    await expect(page.getByLabel("Comment on a block")).toHaveCount(0);
    await expect(page.locator("blockquote")).toHaveText("Version 1 is ready for review.");
    await capture(page, `focused-composer-${width}`);
    await composer.fill("Retain this draft across panel visibility changes.");
    await selectDropdownOption(page.getByRole("combobox", { name: "Comment type" }), "blocking");
    await expect(
      page.getByText("Blocks approval until this request is resolved or superseded."),
    ).toBeVisible();
    await composer.press("Escape");
    await expect(opener).toBeFocused();
    await opener.press("Enter");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Retain this draft across panel visibility changes.");
    await expectDropdownValue(page.getByRole("combobox", { name: "Comment type" }), "blocking");
    await page.getByRole("button", { name: "Discard draft" }).click();
    await selectPassage(page, "keyup");
    await expect(action).toBeEnabled();
    await action.focus();
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await action.press("Enter");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("");
    await expectDropdownValue(page.getByRole("combobox", { name: "Comment type" }), "discussion");
    await page.getByRole("button", { name: "Discard draft" }).click();
    await capture(page, `empty-comments-${width}`);
  });
}

for (const width of [1440, 390]) {
  test(`comment permissions stay unavailable while loading and recover after a failed lookup at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fail = true;
    await page.route("**/api/sessions/preview/reviews?*", async (route) => {
      await gate;
      await route.fulfill(
        fail
          ? { status: 503, json: { error: "Review service temporarily unavailable." } }
          : { json: reviewSnapshot("editable") },
      );
    });
    try {
      await openFixture(page, "editable");
      await expect(page.getByText("Checking comment permissions…").first()).toBeVisible();
      await expectNoAuthoring(page, true);
      await capture(page, `08-comment-permissions-loading-${width}`);
      release();
      await expect(
        page.getByRole("alert").filter({ hasText: "Couldn’t load comments." }),
      ).toBeVisible();
      await expectNoAuthoring(page);
      await capture(page, `09-comment-permissions-unavailable-${width}`);
      fail = false;
      await page.getByRole("button", { name: "Reload comments" }).click();
      await selectPassage(page, "pointerup");
      await expect(
        page.getByRole("button", { name: "Add comment on selected text" }),
      ).toBeEnabled();
    } finally {
      release();
    }
  });

  test(`unauthorized viewers have no keyboard or selection authoring action at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/api/sessions/preview/reviews?*", (route) =>
      route.fulfill({ status: 403, json: { error: "Active workspace membership is required." } }),
    );
    await openFixture(page, "editable");
    await expect(page.getByText("You don’t have permission to comment.").first()).toBeVisible();
    await expectNoAuthoring(page);
    await capture(page, `10-comment-permissions-unauthorized-${width}`);
  });
}

const artifactId = "11111111-1111-4111-8111-111111111111";
const threadId = "22222222-2222-4222-8222-222222222222";
const memberId = "33333333-3333-4333-8333-333333333333";
const source = "# Implementation complete\n\nVersion 1 is ready for review.";
const start = source.indexOf("Version");
const anchor = createArtifactSourceAnchor(source, start, source.length);
const thread: ArtifactReviewThread = {
  id: threadId,
  workspace_id: "44444444-4444-4444-8444-444444444444",
  session_id: "preview",
  artifact_id: artifactId,
  stage_id: "55555555-5555-4555-8555-555555555555",
  stage_slug: "build",
  artifact_version: 1,
  anchor,
  kind: "discussion",
  status: "open",
  author_member_id: memberId,
  author_label: "Alex",
  revision: 1,
  created_at: "2026-11-08T12:00:00Z",
  updated_at: "2026-11-08T12:00:00Z",
};
const comment: ArtifactReviewComment = {
  id: "66666666-6666-4666-8666-666666666666",
  workspace_id: thread.workspace_id,
  thread_id: threadId,
  author_member_id: memberId,
  author_label: "Alex",
  body: "Please explain the retry policy.",
  revision: 1,
  created_at: thread.created_at,
  updated_at: thread.updated_at,
};
function snapshot(reason: "approved" | "archived" | null = null): ReviewThreadListPayload {
  return {
    reviewRevision: 7,
    submittedThreadRevisions: {},
    threads: [thread],
    nextCursor: null,
    counts: { total: 1, open: 1, blocking: 0 },
    viewer: { memberId, canReview: true, readOnlyReason: reason },
  };
}
const apiPattern = /\/api\/sessions\/preview\/reviews(?:[/?].*)?$/;
const wsPattern = /\/realtime\/v1\/websocket/;
const accessToken = [
  { alg: "HS256", typ: "JWT" },
  { sub: memberId, role: "authenticated", exp: 4_102_444_800 },
  "signature",
]
  .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
  .join(".");
/**
 * The panel joins realtime only with a session, so the signed-out fixture page needs one. A script
 * adds it before the app starts: a cookie on the page request would make the server verify it.
 */
async function provideSession(page: Page) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
  const name = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
  const session = {
    access_token: accessToken,
    refresh_token: "fixture-refresh-token",
    token_type: "bearer",
    expires_in: 3_600,
    expires_at: 4_102_444_800,
    user: { id: memberId, aud: "authenticated", app_metadata: {}, user_metadata: {} },
  };
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  await page.addInitScript((cookie) => {
    document.cookie = cookie;
  }, `${name}=${value}; path=/`);
}
const phoenixMessage = z.tuple([
  z.string().nullable(),
  z.string().nullable(),
  z.string(),
  z.string(),
  z.unknown(),
]);
for (const width of [1440, 390]) {
  test(`failed permission refresh keeps retry after successful comments and restores reply at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    let acknowledge: (() => void) | undefined;
    let joinPayload: unknown;
    await page.routeWebSocket(wsPattern, (socket) => {
      socket.onMessage((raw) => {
        if (typeof raw !== "string") return;
        const [joinRef, ref, topic, event, payload] = phoenixMessage.parse(JSON.parse(raw));
        const reply = () =>
          socket.send(
            JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]),
          );
        if (event === "phx_join") {
          joinPayload = payload;
          acknowledge = reply;
        } else if (event === "heartbeat") reply();
      });
    });
    let refreshing = false;
    let pendingComments: Route | undefined;
    const saves: unknown[] = [];
    await page.route(apiPattern, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST") {
        saves.push(request.postDataJSON());
        return route.fulfill({
          json: { comment: { ...comment, body: "Keep my exact reply draft." } },
        });
      }
      if (path.endsWith("/comments")) {
        if (refreshing) {
          pendingComments = route;
          return;
        }
        return route.fulfill({ json: { comments: [comment], nextCursor: null } });
      }
      if (refreshing)
        return route.fulfill({ status: 503, json: { error: "Permission refresh interrupted." } });
      return route.fulfill({ json: snapshot() });
    });
    await provideSession(page);
    await openFixture(page, "editable");
    await page.getByRole("button", { name: /Discussion · open/ }).click();
    const reply = page.getByLabel("Reply to thread");
    await reply.fill("Keep my exact reply draft.");
    await expect(page.getByText(comment.body, { exact: true })).toBeVisible();
    await expect.poll(() => Boolean(acknowledge)).toBe(true);
    expect(joinPayload).toMatchObject({ access_token: accessToken });
    refreshing = true;
    acknowledge?.();
    await expect(page.getByText("Couldn’t load comments.", { exact: false })).toBeVisible();
    await expect.poll(() => Boolean(pendingComments)).toBe(true);
    const refreshedBody = "The comments refresh completed after the permission failure.";
    await pendingComments?.fulfill({
      json: { comments: [{ ...comment, body: refreshedBody }], nextCursor: null },
    });
    await expect(page.getByText(refreshedBody, { exact: true })).toBeVisible();
    await expect(page.getByText("Loading thread…", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reload comments" })).toBeVisible();
    await expect(page.getByText("Couldn’t load comments.", { exact: false })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toHaveCount(0);
    await expect(reply).toHaveCount(0);
    await page.getByRole("heading", { name: "Session interaction preview" }).click();
    await capture(page, `11-permission-refresh-retry-${width}`);
    refreshing = false;
    await page.getByRole("button", { name: "Reload comments" }).click();
    await expect(reply).toHaveValue("Keep my exact reply draft.");
    await expect(page.getByRole("button", { name: "Reply" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Reload comments" })).toHaveCount(0);
    await page.getByRole("heading", { name: "Session interaction preview" }).click();
    await capture(page, `12-permission-refresh-recovered-${width}`);
    await page.getByRole("button", { name: "Reply" }).click();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toMatchObject({ body: "Keep my exact reply draft." });
  });
}

for (const width of [1440, 390]) {
  test(`Rendered artifact selection saves one exact thread after an uncertain retry at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const paragraph = "Repeat 🚀 café é **retry** and `code`.";
    const offset = richReviewSource.lastIndexOf(paragraph);
    const expectedAnchor = createArtifactSourceAnchor(
      richReviewSource,
      Array.from(richReviewSource.slice(0, offset)).length,
      Array.from(richReviewSource.slice(0, offset + paragraph.length)).length,
    );
    const saves: Record<string, unknown>[] = [];
    let saved: ArtifactReviewThread | null = null;
    const body = "Keep this exact second passage attached after refresh.";
    await page.route(apiPattern, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST") {
        const payload = request.postDataJSON();
        saves.push(payload);
        saved ??= { ...thread, artifact_version: 2, anchor: expectedAnchor };
        return saves.length === 1
          ? route.fulfill({ status: 503, json: { error: "Save acknowledgement interrupted." } })
          : route.fulfill({ json: { thread: saved } });
      }
      if (path.endsWith("/comments"))
        return route.fulfill({ json: { comments: [{ ...comment, body }], nextCursor: null } });
      if (path.endsWith(threadId)) return route.fulfill({ json: { thread: saved } });
      return route.fulfill({
        json: {
          ...snapshot(),
          threads: saved ? [saved] : [],
          counts: { total: saved ? 1 : 0, open: saved ? 1 : 0, blocking: 0 },
        },
      });
    });
    await page.goto("/dev/interaction-motion?reviewState=editable&reviewVersion=2&reviewText=rich");
    await expect(page.getByRole("tab", { name: "Review brief" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Comments", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const selected = page.locator(".artifact-content p").nth(1);
    await selected.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
    await selected.dispatchEvent("pointerup");
    const action = page.getByRole("button", { name: "Add comment on selected text" });
    await expect(action).toBeEnabled();
    await capture(page, `full-artifact-selection-${width}`);
    await action.click();
    const composer = page.getByRole("textbox", { name: "Comment", exact: true });
    await expect(composer).toBeFocused();
    await expect(page.locator("blockquote")).toHaveText(paragraph);
    await composer.fill(body);
    await capture(page, `full-artifact-composer-${width}`);
    await page.getByRole("button", { name: "Post comment", exact: true }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Comment not confirmed." }),
    ).toBeVisible();
    await expect(composer).toHaveValue(body);
    await capture(page, `failed-save-draft-${width}`);
    await page.getByRole("button", { name: "Close comments" }).click();
    await page.getByRole("button", { name: "Comments", exact: true }).click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(body);
    await page.getByRole("button", { name: "Post comment", exact: true }).click();
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    expect(saves).toHaveLength(2);
    expect(saves[1]).toEqual(saves[0]);
    expect(saves[0]).toMatchObject({
      artifactId,
      artifactVersion: 2,
      anchor: expectedAnchor,
      body,
    });
    expect(new Set(saves.map((save) => save.requestId)).size).toBe(1);
    await capture(page, `saved-thread-${width}`);
    await page.reload();
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await expect(page.locator("blockquote")).toHaveText(paragraph);
    await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toHaveCount(0);
    await capture(page, `saved-thread-after-refresh-${width}`);
  });
}

for (const kind of ["transformed", "oversized"]) {
  test(`${kind} selections explain how to recover instead of silently failing`, async ({
    page,
  }) => {
    await page.route("**/api/sessions/preview/reviews?*", (route) =>
      route.fulfill({ json: reviewSnapshot("editable") }),
    );
    await page.goto(`/dev/interaction-motion?reviewState=editable&reviewText=${kind}`);
    const paragraph = page.locator(".artifact-content p");
    await paragraph.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
    await paragraph.dispatchEvent("pointerup");
    await expect(
      page.getByRole("status").filter({ hasText: "Select up to 10,000 characters" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Add comment on selected text" })).toHaveCount(0);
    await capture(page, `unsupported-selection-${kind}`);
    await page.getByRole("button", { name: "Open Markdown", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Markdown", selected: true })).toBeVisible();
    const raw = page.locator("pre[data-ts]");
    await raw.evaluate((element) => {
      const range = document.createRange();
      range.setStart(element.firstChild!, 0);
      range.setEnd(element.firstChild!, 4);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
    await raw.dispatchEvent("keyup", { key: "Shift" });
    const action = page.getByRole("button", { name: "Add comment on selected text" });
    await expect(action).toBeEnabled();
    await action.click();
    await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toBeFocused();
    await expect(page.locator("blockquote")).toHaveText(kind === "transformed" ? "café" : "xxxx");
  });
}

test("an unopened selection waits for verified permissions without losing its passage", async ({
  page,
}) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/sessions/preview/reviews?*", async (route) => {
    await gate;
    await route.fulfill({ json: reviewSnapshot("editable") });
  });
  try {
    await page.goto("/dev/interaction-motion?reviewState=editable");
    await selectPassage(page, "pointerup");
    const action = page.getByRole("button", { name: "Add comment on selected text" });
    await expect(action).toBeDisabled();
    await expect(action).toHaveAccessibleDescription("Checking comment permissions…");
    await capture(page, "unopened-selection-permission-loading");
    release();
    await expect(action).toBeEnabled();
    await action.click();
    await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toBeFocused();
    await expect(page.locator("blockquote")).toHaveText("Version 1 is ready for review.");
  } finally {
    release();
  }
});

test("native pointer and keyboard selection can activate the comment action", async ({ page }) => {
  await page.route("**/api/sessions/preview/reviews?*", (route) =>
    route.fulfill({ json: reviewSnapshot("editable") }),
  );
  await page.goto("/dev/interaction-motion?reviewState=editable");
  const text = page.locator(".artifact-content p span");
  await text.dblclick({ position: { x: 10, y: 10 } });
  const action = page.getByRole("button", { name: "Add comment on selected text" });
  await expect(action).toBeEnabled();
  await action.click();
  await expect(page.locator("blockquote")).toHaveText("Version");
  await page.getByRole("button", { name: "Discard draft" }).click();
  // Start from the focusable, read-only artifact region without creating a DOM range.
  await page.getByRole("button", { name: "Comments", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Evidence", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("region", { name: "Artifact text", exact: true })).toBeFocused();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(action).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(action).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toBeFocused();
  await expect(page.locator("blockquote")).toHaveText("Im");
});

test("the selection action stays under the pointer while it is pressed", async ({ page }) => {
  await page.route("**/api/sessions/preview/reviews?*", (route) =>
    route.fulfill({ json: reviewSnapshot("editable") }),
  );
  await page.goto("/dev/interaction-motion?reviewState=editable");
  await page.locator(".artifact-content p span").dblclick({ position: { x: 10, y: 10 } });
  const action = page.getByRole("button", { name: "Add comment on selected text" });
  await expect(action).toBeEnabled();
  const rest = await action.boundingBox();
  // A person holds the button far longer than an instant synthetic click. The
  // pressed style must not move the action out from under the pointer.
  await action.hover({ position: { x: 12, y: 4 } });
  await page.mouse.down();
  await page.waitForTimeout(200);
  const pressed = await action.boundingBox();
  await page.mouse.up();
  expect(Math.abs((pressed?.y ?? 0) - (rest?.y ?? 0))).toBeLessThanOrEqual(1);
  await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toBeFocused();
  await expect(page.locator("blockquote")).toHaveText("Version");
});

for (const mode of ["rendered", "raw"]) {
  test(`${mode} code selection keeps exact Unicode source coordinates`, async ({ page }) => {
    let saved: Record<string, unknown> | undefined;
    await page.route(apiPattern, (route) => {
      if (route.request().method() === "POST") {
        saved = route.request().postDataJSON();
        return route.fulfill({ status: 503, json: { error: "Fixture captured the save." } });
      }
      return route.fulfill({ json: reviewSnapshot("editable") });
    });
    await page.goto("/dev/interaction-motion?reviewState=editable&reviewText=rich");
    if (mode === "raw") await page.getByRole("tab", { name: "Markdown", exact: true }).click();
    const text = mode === "raw" ? page.locator("pre[data-ts]") : page.locator("pre code [data-ts]");
    const quote = "rocket = '🚀'";
    await text.evaluate((element, selected) => {
      const node = element.firstChild!;
      const from = node.textContent!.indexOf(selected);
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, from + selected.length);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    }, quote);
    await text.dispatchEvent("pointerup");
    const action = page.getByRole("button", { name: "Add comment on selected text" });
    await expect(action).toBeEnabled();
    await action.click();
    const composer = page.getByRole("textbox", { name: "Comment", exact: true });
    await expect(composer).toBeFocused();
    await expect(page.locator("blockquote")).toHaveText(quote);
    await composer.fill("Review this exact code.");
    await page.getByRole("button", { name: "Post comment", exact: true }).click();
    await expect.poll(() => saved).toBeDefined();
    const from = richReviewSource.indexOf(quote);
    expect(saved).toMatchObject({
      artifactId,
      artifactVersion: 1,
      anchor: createArtifactSourceAnchor(
        richReviewSource,
        Array.from(richReviewSource.slice(0, from)).length,
        Array.from(richReviewSource.slice(0, from + quote.length)).length,
      ),
    });
  });
}
