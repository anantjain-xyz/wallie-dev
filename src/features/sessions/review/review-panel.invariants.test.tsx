// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { SessionPhaseStatus } from "@/features/sessions/types";

import {
  sessionReviewReadOnlyReason,
  type ReviewReadOnlyReason,
  type ReviewSessionReadOnlyReason,
} from "./comment-access";
import { ArtifactReviewPanel, type ArtifactReviewPanelProps } from "./review-panel";
import { createArtifactSourceAnchor } from "./source-anchor";
import type { ArtifactReviewThread, ReviewThreadListPayload } from "./types";

const realtime = vi.hoisted(() => ({ change: () => {} }));
const publicConfig = vi.hoisted(() => ({ publishableKey: "key", url: "https://example.test" }));
vi.mock("@/lib/supabase/public-config-provider", () => ({
  useSupabasePublicConfig: () => publicConfig,
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => {
    const channel = {
      on: (_event: string, _options: object, callback: () => void) => {
        realtime.change = callback;
        return channel;
      },
      subscribe: () => channel,
    };
    return { channel: () => channel, removeChannel() {} };
  },
}));

const anchor = createArtifactSourceAnchor("Review this paragraph.", 0, 11);
const thread = (id: string, kind: ArtifactReviewThread["kind"]): ArtifactReviewThread => ({
  anchor,
  artifact_id: "artifact-1",
  artifact_version: 1,
  author_label: "Alex",
  author_member_id: "member-1",
  created_at: "2026-11-05T00:00:00Z",
  id,
  kind,
  revision: 1,
  session_id: "session-1",
  stage_id: "stage-1",
  stage_slug: "plan",
  status: "open",
  updated_at: "2026-11-05T00:00:00Z",
  workspace_id: "workspace-1",
});
const threadsPayload = (
  readOnlyReason: ReviewSessionReadOnlyReason | null = null,
): ReviewThreadListPayload => ({
  counts: { blocking: 0, open: 1, total: 1 },
  nextCursor: null,
  reviewRevision: 1,
  submittedThreadRevisions: {},
  threads: [thread("thread-1", "discussion")],
  viewer: { canReview: true, memberId: "member-1", readOnlyReason },
});
const isThreadList = (url: string) =>
  new URL(url, "http://localhost").pathname.endsWith("/reviews");

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
function stubFetch(fetch: Fetch) {
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => fetch(url, init));
}
const answer: Fetch = async (url) =>
  Response.json(isThreadList(url) ? threadsPayload() : { comments: [], nextCursor: null });

function panel(props: Partial<ArtifactReviewPanelProps> = {}) {
  return (
    <OverlayProvider>
      <ArtifactReviewPanel
        anchor={null}
        artifactId="artifact-1"
        artifactVersion={1}
        historical={false}
        onClearAnchor={() => {}}
        sessionId="session-1"
        {...props}
      />
    </OverlayProvider>
  );
}
const settle = () => act(async () => {});

setUpOverlayDom();
beforeEach(() => window.history.replaceState(null, "", "/w/acme/sessions/1"));

describe("read-only comments", () => {
  /** What the panel must talk about for each cause, and so must not for the others. */
  const topics: Record<ReviewReadOnlyReason, RegExp> = {
    approved: /completed session/i,
    archived: /archived/i,
    historical_review: /linked review/i,
    loading: /checking/i,
    unauthorized: /permission to comment/i,
    unavailable: /couldn’t check/i,
  };
  const session = (archivedAt: string | null, phaseStatus: SessionPhaseStatus) =>
    sessionReviewReadOnlyReason({ archivedAt, phaseStatus });
  const archivedAt = "2026-11-05T00:00:00Z";
  const status =
    (code: number): Fetch =>
    async () =>
      Response.json({ error: "No" }, { status: code });
  const viewer =
    (reason: ReviewSessionReadOnlyReason | null): Fetch =>
    async (url) =>
      isThreadList(url) ? Response.json(threadsPayload(reason)) : answer(url);
  type Cause = [ReviewReadOnlyReason | null, string, ReviewSessionReadOnlyReason | null, Fetch];
  const causes: Cause[] = [
    ...(["approved", "awaiting_review", "in_progress", "rejected"] as const).flatMap(
      (phase): Cause[] => {
        const live = phase === "approved" ? phase : null;
        return [
          ["archived", `an archived, ${phase} session`, session(archivedAt, phase), answer],
          [
            "archived",
            `the server's archived, ${phase} session`,
            null,
            viewer(session(archivedAt, phase)),
          ],
          [live, `an unarchived, ${phase} session`, session(null, phase), answer],
          [live, `the server's unarchived, ${phase} session`, null, viewer(session(null, phase))],
        ];
      },
    ),
    ["historical_review", "a linked, earlier review", "historical_review", answer],
    ["unauthorized", "a 401 answer", null, status(401)],
    ["unauthorized", "a 403 answer", null, status(403)],
    ["unavailable", "a 500 answer", null, status(500)],
    ["loading", "no answer yet", null, () => new Promise(() => {})],
  ];

  // Fix: 702864cf (#615)
  it.each(causes)("say %s, and no other cause, for %s", async (reason, _name, parent, fetch) => {
    stubFetch(fetch);
    render(panel({ readOnlyReason: parent }));
    await settle();
    const text = screen.getByRole("complementary").textContent ?? "";
    const named = Object.entries(topics).filter(([, topic]) => topic.test(text));
    expect(named.map(([cause]) => cause)).toEqual(reason ? [reason] : []);
  });
});

describe("comment composer", () => {
  // Fix: 714edc93 (#610)
  it("returns to a discussion with an empty body after every saved comment, and keeps the draft after every failed one", async () => {
    const comment = fc.record({
      blocking: fc.boolean(),
      body: fc.constantFrom("Explain the retries.", "Name the owner.", "Add a rollback step."),
      // How many times the server rejects the comment before it is saved.
      rejections: fc.constantFrom(0, 0, 1),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(comment, { maxLength: 2 }),
        fc.array(comment, { maxLength: 2 }),
        async (before, after) => {
          cleanup();
          const saved: unknown[] = [];
          let rejections = 0;
          stubFetch(async (url, init) => {
            if (init?.method !== "POST") return answer(url);
            if (rejections-- > 0) return Response.json({ error: "Down" }, { status: 503 });
            const { body, kind } = JSON.parse(String(init.body)) as ArtifactReviewThread & {
              body: string;
            };
            saved.push([kind, body]);
            return Response.json({ thread: thread(`thread-${saved.length + 1}`, kind) });
          });
          function Artifact() {
            const [selected, setSelected] = useState(false);
            return (
              <>
                <button onClick={() => setSelected(true)}>Select text</button>
                {panel({
                  anchor: selected ? anchor : null,
                  onClearAnchor: () => setSelected(false),
                })}
              </>
            );
          }
          render(<Artifact />);
          await settle();
          const kind = () => screen.getByRole("combobox", { name: /Comment type/ });
          const body = () => screen.getByLabelText<HTMLTextAreaElement>("Comment", { exact: true });
          const post = () =>
            act(async () => {
              // fetch, its JSON body and the state it sets settle over several microtasks.
              fireEvent.submit(body().form!);
              for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
            });

          // Every run saves a blocker that another comment follows.
          const blocker = { blocking: true, body: "Fix this first.", rejections: 0 };
          const follower = { blocking: false, body: "Nice.", rejections: 0 };
          const comments = [...before, blocker, follower, ...after];
          for (const next of comments) {
            fireEvent.click(screen.getByRole("button", { name: "Select text" }));
            expect(kind().textContent).toBe("Discussion");
            expect(body().value).toBe("");
            if (next.blocking) {
              fireEvent.click(kind());
              fireEvent.click(screen.getByRole("option", { name: "Blocking request" }));
            }
            fireEvent.change(body(), { target: { value: next.body } });
            rejections = next.rejections;
            for (let attempt = 0; attempt < next.rejections; attempt += 1) {
              await post();
              expect(kind().textContent).toBe(next.blocking ? "Blocking request" : "Discussion");
              expect(body().value).toBe(next.body);
            }
            await post();
            expect(screen.queryByLabelText("Comment", { exact: true })).toBeNull();
          }
          expect(saved).toEqual(
            comments.map((next) => [next.blocking ? "blocking" : "discussion", next.body]),
          );
        },
      ),
      { numRuns: 10 },
    );
  });
});

describe("overlapping refreshes", () => {
  type Resource = "comments" | "threads";
  const outcome = fc.constantFrom("fail", "ok");
  /** One or two refreshes, each loading threads and comments, answered in any order. */
  const refreshes = fc.array(fc.record({ comments: outcome, threads: outcome }), {
    maxLength: 2,
    minLength: 1,
  });
  const schedule = refreshes.chain((outcomes) => {
    const requests = outcomes.flatMap((result, refresh) =>
      (["threads", "comments"] as const).map((resource) => ({
        ok: result[resource] === "ok",
        refresh,
        resource,
      })),
    );
    return fc.shuffledSubarray(requests, {
      maxLength: requests.length,
      minLength: requests.length,
    });
  });
  /** Always checked: one resource fails and the other then loads, both ways round. */
  const hidden = (failed: Resource, loaded: Resource) => [
    { ok: false, refresh: 0, resource: failed },
    { ok: true, refresh: 0, resource: loaded },
  ];

  // Fix: 702864cf (#615)
  it("show a load error, with its Reload action, exactly until the newest request for that resource succeeds", async () => {
    await fc.assert(
      fc.asyncProperty(schedule, async (answers) => {
        cleanup();
        stubFetch(answer);
        render(panel());
        await settle();
        const list = screen.getByRole("list", { name: "Artifact review threads" });
        fireEvent.click(within(list).getByRole("button", { name: /Discussion/ }));
        await settle();
        await waitFor(() => expect(screen.queryByText("Loading comments…")).toBeNull());

        const waiting = new Map<string, (response: Response) => void>();
        let refresh = 0;
        stubFetch((url) => {
          const { promise, resolve } = Promise.withResolvers<Response>();
          waiting.set(`${isThreadList(url) ? "threads" : "comments"}-${refresh}`, resolve);
          return promise;
        });
        const newest = Math.max(...answers.map((request) => request.refresh));
        for (; refresh <= newest; refresh += 1) await act(async () => realtime.change());

        const failed = { comments: false, threads: false };
        for (const request of answers) {
          await act(async () => {
            waiting.get(`${request.resource}-${request.refresh}`)!(
              request.ok
                ? await answer(request.resource === "threads" ? "/reviews" : "/comments")
                : Response.json({ error: "Down" }, { status: 503 }),
            );
            for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
          });
          if (request.refresh === newest) failed[request.resource] = !request.ok;
          const shown = screen.queryByRole("button", { name: "Reload comments" }) !== null;
          expect(shown, `after ${JSON.stringify(request)}`).toBe(failed.comments || failed.threads);
        }
      }),
      { examples: [[hidden("threads", "comments")], [hidden("comments", "threads")]], numRuns: 25 },
    );
  });
});

describe("thread link", () => {
  const decision = ["reviewStageId", "reviewRevision", "clarificationId"];

  // Fix: 46518f72 (#806)
  it("opens the thread without the review decision target of the page it was copied from, and keeps every other parameter", async () => {
    const parameter = fc.tuple(
      fc.constantFrom("artifactId", "artifactStage", "artifactVersion", "factory", "q"),
      fc.constantFrom("1", "older", "a b&c"),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(parameter, { maxLength: 4, selector: ([name]) => name }),
        fc.subarray(decision, { minLength: 1 }),
        async (current, target) => {
          cleanup();
          stubFetch(answer);
          const search = new URLSearchParams([...current, ...target.map((name) => [name, "7"])]);
          window.history.replaceState(null, "", `/w/acme/sessions/1?${search}`);
          render(panel());
          await settle();
          const list = screen.getByRole("list", { name: "Artifact review threads" });
          fireEvent.click(within(list).getByRole("button", { name: /Discussion/ }));
          await settle();
          const link = screen.getByRole<HTMLAnchorElement>("link", { name: "Thread link" });
          expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({
            ...Object.fromEntries(current),
            artifactId: "artifact-1",
            artifactStage: "plan",
            artifactVersion: "1",
            reviewThread: "thread-1",
          });
        },
      ),
      { numRuns: 15 },
    );
  });
});
