// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeArtifactFeedbackSubmissions } from "@/features/sessions/review/submission-events";

import {
  reconcilePhaseMutationResult,
  SessionDetailPageClient,
} from "@/features/sessions/detail/session-detail-page-client";

import {
  SessionActivityPlaceholder,
  useSessionActivityPresentation,
} from "./session-activity-presentation";

import type { ToastInput } from "@/components/ui/toast";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { useSessionRefresh } from "@/features/sessions/detail/session-refresh-context";
import type { SessionReviewData } from "@/features/sessions/detail/data";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import type { ExactSessionReviewTarget } from "@/lib/sessions/review-link";

vi.mock("@/features/sessions/detail/use-approval-review", () => ({
  useApprovalReview: () => ({
    confirmedRevision: mocked.approvalReview?.reviewRevision ?? null,
    value: mocked.approvalReview,
    error: null,
    refresh: vi.fn(),
  }),
}));

const feedbackEventCleanups: Array<() => void> = [];
const feedbackArtifactId = "22222222-2222-4222-8222-222222222222";
const feedbackBatchId = "33333333-3333-4333-8333-333333333333";

function watchFeedbackSubmission(sessionId: string) {
  const accepted = vi.fn();
  feedbackEventCleanups.push(
    subscribeArtifactFeedbackSubmissions({ sessionId, artifactId: feedbackArtifactId }, accepted),
  );
  return accepted;
}

vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: (
    client: { removeChannel: (channel: unknown) => void },
    channel: { subscribe: (onStatus: unknown) => void },
    onStatus: unknown,
  ) => {
    channel.subscribe(onStatus);
    return () => client.removeChannel(channel);
  },
}));

const mocked = vi.hoisted(() => {
  const refresh = vi.fn();
  return {
    refresh,
    pushToast: vi.fn<(toast: ToastInput) => number>(),
    router: { refresh, replace: vi.fn() },
    statuses: new Map<string, (status: string) => void>(),
    rpc: vi.fn(),
    handlers: new Map<string, (payload: unknown) => void>(),
    approvalReview: { reviewRevision: 7, blockingCount: 0 },
    searchParams: new URLSearchParams(),
    prMerge: null as { mergesOnFinalApproval: boolean; request: null } | null,
  };
});

vi.mock("@/features/sessions/detail/use-session-pr-merge", () => ({
  useSessionPrMerge: () => mocked.prMerge,
}));

vi.mock("@/components/ui/toast", () => ({
  ToastProvider: ({ children }: { children: ReactNode }) => children,
  useOptionalToast: () => ({ pushToast: mocked.pushToast }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/7",
  useRouter: () => mocked.router,
  useSearchParams: () => mocked.searchParams,
}));

vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: vi.fn(() => ({
    rpc: mocked.rpc,
    channel: (name: string) => ({
      on: function on(
        _event: string,
        config: { table: string },
        callback: (payload: unknown) => void,
      ) {
        mocked.handlers.set(config.table, callback);
        return this;
      },
      subscribe: function subscribe(callback: (status: string) => void) {
        mocked.statuses.set(name, callback);
        return this;
      },
    }),
    removeChannel: vi.fn(),
  })),
}));

vi.mock("@/features/wallie/session-wallie-panel", () => ({
  SessionWalliePanel: () => null,
}));

function makeSessionDetailData(): SessionReviewData {
  return {
    creatorDisplayName: null,
    session: {
      archivedAt: null,
      artifacts: [],
      attachments: [],
      createdAt: "2026-06-07T10:00:00.000Z",
      currentArtifactId: "artifact-1",
      currentArtifactVersion: 1,
      currentStageId: "stage-1",
      currentStageSlug: "product",
      id: "11111111-1111-4111-8111-111111111111",
      linearIssueId: null,
      linearIssueUrl: null,
      number: 7,
      phaseCompletions: [],
      phaseStatus: "awaiting_review",
      pipeline: {
        stages: [
          {
            description: "Define the product",
            id: "stage-1",
            name: "Product",
            position: 0,
            slug: "product",
          },
        ],
      },
      promptMd: "Build the title editor",
      pullRequests: [],
      title: "Editable Session",
      updatedAt: "2026-06-07T11:00:00.000Z",
    },
    workspaceSlug: "acme",
  };
}

function renderDetail(
  overrides: {
    activity?: ReactNode;
    browseReturn?: Parameters<typeof SessionDetailPageClient>[0]["browseReturn"];
    canReview?: boolean;
    data?: SessionReviewData;
    initialFormattedArtifact?: ReactNode | null;
    initialFormattedArtifactKey?: string | null;
  } = {},
) {
  return renderToStaticMarkup(
    createElement(SessionDetailPageClient, {
      activity: overrides.activity ?? null,
      browseReturn: overrides.browseReturn,
      canReview: overrides.canReview ?? true,
      initialData: overrides.data ?? makeSessionDetailData(),
      initialFormattedArtifact: overrides.initialFormattedArtifact ?? null,
      initialFormattedArtifactKey: overrides.initialFormattedArtifactKey ?? null,
      repository: {
        defaultBranch: "main",
        fullName: "acme/app",
        htmlUrl: "https://github.com/acme/app",
      },
    }),
  );
}

function exactReviewFixture(overrides: Partial<ExactSessionReviewTarget> = {}) {
  const data = makeSessionDetailData();
  const target = {
    artifactId: feedbackArtifactId,
    artifactVersion: 1,
    stageId: "44444444-4444-4444-8444-444444444444",
    stageSlug: "product",
    reviewRevision: 7,
    clarificationId: null,
    ...overrides,
  };
  data.session.pipeline.stages[0].id = target.stageId;
  data.session.currentStageId = target.stageId;
  data.session.currentArtifactId = target.artifactId;
  const artifact = {
    id: target.artifactId,
    stageSlug: target.stageSlug,
    version: target.artifactVersion,
    createdAt: data.session.updatedAt,
    payload: "Pinned product artifact",
    sanitizedHtml: "<p>Pinned product artifact</p>",
  };
  return { artifact, data, target };
}

function renderExactReview(data: SessionReviewData, target: ExactSessionReviewTarget) {
  return render(
    createElement(SessionDetailPageClient, {
      activity: null,
      initialData: data,
      initialExactReviewTarget: target,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
    }),
  );
}

async function queuePendingRejection(exact = false) {
  function ReviewPhase() {
    return createElement("span", null, useSessionActivityPresentation()?.currentStage.phaseStatus);
  }
  const { artifact, data, target } = exactReviewFixture({ artifactVersion: 2 });
  data.session.currentArtifactVersion = artifact.version;
  data.session.artifacts = [artifact];
  const previous = { ...artifact, id: "earlier-artifact", version: 1, payload: "Earlier review" };
  const response = Promise.withResolvers<Response>();
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/phase-action")) return response.promise;
    if (url.pathname.endsWith("/artifacts")) {
      const id = url.searchParams.get("artifactId");
      if (id) return Response.json({ artifact: id === previous.id ? previous : artifact });
      return Response.json({ artifacts: [previous] });
    }
    if (url.pathname.endsWith("/reviews"))
      return Response.json({
        reviewRevision: target.reviewRevision,
        submittedThreadRevisions: {},
        threads: [],
        nextCursor: null,
        counts: { total: 0, open: 0, blocking: 0 },
        viewer: { memberId: "member-1", canReview: true, readOnlyReason: null },
      });
    return Response.json({ stageId: target.stageId, canApprove: true });
  });
  const detail = (initialData = data) =>
    createElement(SessionDetailPageClient, {
      activity: createElement(ReviewPhase),
      initialData,
      initialExactReviewTarget: exact ? target : undefined,
      initialFormattedArtifact: createElement("p", null, "Full artifact body"),
      initialFormattedArtifactKey: `${initialData.session.id}:product:id:${initialData.session.currentArtifactId}`,
    });
  const view = render(detail(), { wrapper: OverlayProvider });
  const rendered = await screen.findByRole("tabpanel", { name: "Rendered" });
  await within(rendered).findByText("Full artifact body");
  expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
  const note = "Keep the keyboard focus visible.";
  fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
  await screen.findByText("No inline comments on this artifact yet.");
  fireEvent.change(screen.getByRole("textbox", { name: "Feedback for Wallie" }), {
    target: { value: note },
  });
  fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
  const settle = (result: Response) => act(async () => response.resolve(result));
  return { artifact, data, detail, note, rendered, request, settle, target, view };
}

afterEach(() => {
  for (const unsubscribe of feedbackEventCleanups.splice(0)) unsubscribe();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  mocked.refresh.mockReset();
  mocked.pushToast.mockReset();
  mocked.rpc.mockReset();
  mocked.prMerge = null;
  mocked.searchParams = new URLSearchParams();
  vi.mocked(createSupabaseBrowserClient).mockClear();
  mocked.statuses.clear();
  mocked.handlers.clear();
  mocked.approvalReview = { reviewRevision: 7, blockingCount: 0 };
});

describe("SessionDetailPageClient", () => {
  it("renders the initial review without creating a browser client", () => {
    const markup = renderDetail();
    expect(markup).toContain("Product artifact");
    expect(createSupabaseBrowserClient).not.toHaveBeenCalled();
  });

  it("only submits approval for the pinned artifact and review revision", async () => {
    const { artifact, data, target } = exactReviewFixture();
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/artifacts?")) return Response.json({ artifact });
      return Response.json({ error: "Review is stale." }, { status: 409 });
    });
    renderExactReview(data, target);

    await waitFor(() => expect(screen.getByText(artifact.payload)).toBeVisible());
    fireEvent.click(await screen.findByRole("button", { name: "Approve Product" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        `/api/sessions/${data.session.id}/phase-action`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            action: "approve",
            expectedReviewRevision: target.reviewRevision,
            artifactId: target.artifactId,
            stageId: target.stageId,
            version: target.artifactVersion,
          }),
        }),
      ),
    );
  });

  it("keeps an anchored artifact read-only when a newer review revision exists", async () => {
    const { artifact, data, target } = exactReviewFixture();
    mocked.approvalReview = { reviewRevision: target.reviewRevision + 1, blockingCount: 0 };
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      return url.includes("/artifacts?") ? Response.json({ artifact }) : Response.json({});
    });
    renderExactReview(data, target);

    await waitFor(() => expect(screen.getByText(artifact.payload)).toBeVisible());
    expect(screen.getByText("This link points to an older review.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open current review" })).toHaveAttribute(
      "href",
      "/w/acme/sessions/7",
    );
    expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
    expect(request.mock.calls.some(([url]) => String(url).endsWith("/phase-action"))).toBe(false);
  });

  it("keeps the exact clarification draft while its current status is being checked", async () => {
    const { artifact, data, target } = exactReviewFixture({
      clarificationId: "55555555-5555-4555-8555-555555555555",
    });
    data.session.specificationStageId = target.stageId;
    const specification = {
      stageId: target.stageId,
      artifactId: artifact.id,
      artifactVersion: artifact.version,
      reviewable: true,
      clarification: {
        id: target.clarificationId,
        artifactId: artifact.id,
        artifactVersion: artifact.version,
        reviewRevision: target.reviewRevision,
        question: "Which region should launch first?",
        status: "pending",
        executionExhausted: false,
      },
    };
    let readSpecification = Promise.resolve(Response.json(specification));
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/artifacts?")) return Response.json({ artifact });
      if (url.endsWith("/specification") && init?.method !== "POST") return readSpecification;
      return Response.json({});
    });
    renderExactReview(data, target);

    const input = await screen.findByRole("textbox", { name: "Your answer" });
    await waitFor(() => expect(input).toBeEnabled());
    const submit = screen.getByRole("button", { name: "Send answer" });
    fireEvent.change(input, { target: { value: "Launch in Europe first." } });
    expect(submit).toBeEnabled();

    const inFlight = Promise.withResolvers<Response>();
    readSpecification = inFlight.promise;
    fireEvent.focus(window);
    expect(screen.getByRole("textbox", { name: "Your answer" })).toBe(input);
    expect(input).toHaveValue("Launch in Europe first.");
    expect(input).toBeDisabled();
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);

    inFlight.resolve(Response.json(specification));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(input).toHaveValue("Launch in Europe first.");

    readSpecification = Promise.resolve(new Response(null, { status: 403 }));
    fireEvent.focus(window);
    expect(await screen.findByText("Couldn’t verify this clarification.")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Your answer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
  });

  it("does not replace the anchored specification question with a newer question", async () => {
    const { artifact, data, target } = exactReviewFixture({
      clarificationId: "55555555-5555-4555-8555-555555555555",
    });
    data.session.specificationStageId = target.stageId;
    const question = "Which region should launch first?";
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/artifacts?")) return Response.json({ artifact });
      if (url.endsWith("/specification"))
        return Response.json({
          stageId: target.stageId,
          artifactId: artifact.id,
          artifactVersion: artifact.version,
          reviewable: true,
          clarification: {
            id: "66666666-6666-4666-8666-666666666666",
            artifactId: artifact.id,
            artifactVersion: artifact.version,
            reviewRevision: target.reviewRevision + 1,
            question,
            status: "pending",
            executionExhausted: false,
          },
        });
      return Response.json({});
    });
    renderExactReview(data, target);

    expect(await screen.findByText("This link points to an older review.")).toBeVisible();
    await waitFor(() => expect(screen.getByText(artifact.payload)).toBeVisible());
    expect(screen.queryByText(question)).toBeNull();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
    expect(request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });

  it("does not replace a pinned artifact after the session advances to another stage", async () => {
    const { artifact, data, target } = exactReviewFixture();
    data.session.pipeline.stages.push({
      id: "stage-2",
      slug: "build",
      name: "Build",
      position: 1,
      description: "Build",
    });
    data.session.currentStageId = "stage-2";
    data.session.currentStageSlug = "build";
    data.session.currentArtifactId = "artifact-next";
    data.session.phaseStatus = "in_progress";
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes(`artifactId=${artifact.id}`)) return Response.json({ artifact });
      return Response.json({});
    });
    renderExactReview(data, target);

    await waitFor(() => expect(screen.getByText(artifact.payload)).toBeVisible());
    expect(screen.getByRole("region", { name: "Product artifact" })).toBeVisible();
    expect(screen.getByText("This review is no longer open.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
    expect(request.mock.calls.some(([url]) => String(url).includes("stage=build"))).toBe(false);
  });

  it("allows run-level cancellation for rejected reruns but suppresses it when archived", () => {
    function CancellationProbe() {
      const presentation = useSessionActivityPresentation();
      return createElement(
        "span",
        null,
        presentation?.stopControl === undefined
          ? "Run cancellation available"
          : "Run cancellation suppressed",
      );
    }
    const data = makeSessionDetailData();
    data.session.phaseStatus = "rejected";
    expect(renderDetail({ data, activity: createElement(CancellationProbe) })).toContain(
      "Run cancellation available",
    );
    data.session.archivedAt = data.session.updatedAt;
    expect(renderDetail({ data, activity: createElement(CancellationProbe) })).toContain(
      "Run cancellation suppressed",
    );
  });

  it("keeps session context and input independent of the selected stage, including stages without output", async () => {
    const data = makeSessionDetailData();
    data.creatorDisplayName = "Ada Lovelace";
    data.session.pipeline.stages.push({
      id: "build",
      slug: "build",
      name: "Build",
      description: "Implement",
      position: 1,
    });
    data.session.currentStageId = "build";
    data.session.currentStageSlug = "build";
    data.session.phaseStatus = "in_progress";
    data.session.currentArtifactVersion = 0;
    data.session.phaseCompletions = [
      { stageId: "stage-1", stageSlug: "product", completedAt: data.session.updatedAt },
    ];
    data.session.artifacts = [
      {
        stageSlug: "product",
        version: 1,
        payload: "Approved approach",
        createdAt: data.session.updatedAt,
      },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
    render(
      createElement(SessionDetailPageClient, {
        activity: createElement(SessionActivityPlaceholder, null, "Waiting for build"),
        initialData: data,
        initialFormattedArtifact: createElement("p", null, "Approved approach"),
        initialFormattedArtifactKey: `${data.session.id}:product:1`,
      }),
    );
    const context = screen.getByRole("region", { name: "Session context" });
    expect(context.textContent).not.toContain("No Linear issue");
    expect(context.textContent).not.toContain("No pull request");
    expect(screen.queryByRole("region", { name: "Build artifact" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Original request" }));
    expect(screen.getByRole("region", { name: "Original request" }).textContent).toContain(
      data.session.promptMd,
    );
    fireEvent.click(screen.getByRole("button", { name: "Product: Completed" }));
    expect(screen.getByRole("region", { name: "Product artifact" })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get("artifactStage")).toBe("product");
    fireEvent.click(screen.getByRole("button", { name: "Build: In progress" }));
    expect(screen.queryByRole("region", { name: "Product artifact" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Build artifact" })).toBeNull();
    expect(new URLSearchParams(window.location.search).has("artifactStage")).toBe(false);
    expect(screen.getByRole("region", { name: "Session context" })).toBe(context);
    expect(screen.getByRole("region", { name: "Original request" })).toBeTruthy();
    window.history.replaceState(window.history.state, "", "/");
  });

  describe("artifact links across a stage change", () => {
    const createdAt = "2026-06-07T11:00:00.000Z";
    const artifact = (id: string, stageSlug: string, version: number) => ({
      id,
      stageSlug,
      version,
      payload: `${id} body`,
      sanitizedHtml: `<p>${id} body</p>`,
      createdAt,
    });
    const productV1 = artifact("product-v1", "product", 1);
    const productV2 = artifact("product-v2", "product", 2);
    const buildV1 = artifact("build-v1", "build", 1);

    function openLink(query: string, currentStageSlug: "product" | "build") {
      const data = makeSessionDetailData();
      data.session.pipeline.stages.push({
        id: "stage-2",
        slug: "build",
        name: "Build",
        description: "Build",
        position: 1,
      });
      const onBuild = currentStageSlug === "build";
      data.session.currentStageId = onBuild ? "stage-2" : "stage-1";
      data.session.currentStageSlug = currentStageSlug;
      data.session.currentArtifactId = onBuild ? null : productV2.id;
      data.session.currentArtifactVersion = onBuild ? 0 : 2;
      data.session.phaseStatus = onBuild ? "in_progress" : "awaiting_review";
      data.session.artifacts = [productV2];
      // Like Next, the hook keeps the loaded query while replaceState moves the address on.
      mocked.searchParams = new URLSearchParams(query);
      window.history.replaceState(null, "", `/w/acme/sessions/7?${query}`);
      const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = new URL(String(input), "http://localhost");
        if (!url.pathname.endsWith("/artifacts")) return Response.json({});
        const match = [productV1, productV2, buildV1].find(
          (row) =>
            row.stageSlug === url.searchParams.get("stage") &&
            row.id === (url.searchParams.get("artifactId") ?? row.id),
        );
        return match
          ? Response.json({ artifact: match })
          : Response.json({ error: "Artifact not found." }, { status: 404 });
      });
      const detail = (initialData: SessionReviewData) =>
        createElement(SessionDetailPageClient, {
          activity: null,
          initialData,
          initialFormattedArtifact: null,
          initialFormattedArtifactKey: null,
        });
      const view = render(detail(data), { wrapper: OverlayProvider });
      const moveToBuild = (withArtifact: boolean) => {
        const next = structuredClone(data);
        next.session.currentStageId = "stage-2";
        next.session.currentStageSlug = "build";
        next.session.currentArtifactId = withArtifact ? buildV1.id : null;
        next.session.currentArtifactVersion = withArtifact ? 1 : 0;
        next.session.phaseStatus = withArtifact ? "awaiting_review" : "in_progress";
        next.session.artifacts = withArtifact ? [productV2, buildV1] : [productV2];
        next.session.updatedAt = withArtifact
          ? "2026-06-07T13:00:00.000Z"
          : "2026-06-07T12:00:00.000Z";
        view.rerender(detail(next));
      };
      return { moveToBuild, request };
    }

    // The panel remounts while a stage change settles, so look the text up again on every try.
    const expectBody = (text: string) =>
      waitFor(() => expect(screen.getByText(text)).toBeVisible());

    async function expectBuildReview(request: { mock: { calls: unknown[][] } }) {
      await expectBody("build-v1 body");
      expect(screen.queryByText("Artifact not found.")).toBeNull();
      expect(screen.queryByText(/^Older version/)).toBeNull();
      const urls = request.mock.calls.map(([url]) => String(url));
      expect(urls.filter((url) => /stage=build.*artifactId=product/.test(url))).toEqual([]);
    }

    afterEach(() => window.history.replaceState(null, "", "/"));

    it.each(["artifactId=product-v1&artifactStage=product", "artifactId=product-v1"])(
      "opens the next stage's first artifact after the session advances from %s",
      async (query) => {
        const { moveToBuild, request } = openLink(query, "product");
        await expectBody("product-v1 body");

        moveToBuild(false);
        await waitFor(() => expect(screen.queryByText("product-v1 body")).toBeNull());

        moveToBuild(true);
        await expectBuildReview(request);
        expect(window.location.search).toBe("");
      },
    );

    it.each(["", "&browserScreenshotEvidence=1"])(
      "forgets the linked artifact once another stage is selected%s",
      async (suffix) => {
        const { moveToBuild, request } = openLink(
          `artifactId=product-v1&artifactVersion=1&artifactStage=product${suffix}`,
          "build",
        );
        await expectBody("product-v1 body");

        fireEvent.click(screen.getByRole("button", { name: "Build: In progress" }));
        expect(screen.queryByRole("region", { name: "Build artifact" })).toBeNull();

        moveToBuild(true);
        await expectBuildReview(request);
        expect(new URLSearchParams(window.location.search).has("artifactId")).toBe(false);

        fireEvent.click(screen.getByRole("button", { name: /^Product: / }));
        await expectBody("product-v2 body");
        expect(screen.queryByText("product-v1 body")).toBeNull();
      },
    );
  });

  it("does not send a decision if the displayed version differs from the current artifact", () => {
    const data = makeSessionDetailData();
    data.session.currentArtifactVersion = 2;
    data.session.artifacts = [
      {
        id: "artifact-1",
        stageSlug: "product",
        version: 1,
        payload: "Reviewed output",
        createdAt: data.session.updatedAt,
      },
    ];
    data.session.pipeline.stages.push({
      id: "stage-2",
      slug: "build",
      name: "Build",
      position: 1,
      description: "Build",
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/phase-action"))
          return Promise.resolve(Response.json({ error: "Review is stale." }, { status: 409 }));
        if (url.endsWith("/approval-review?include=blockingTarget"))
          return Promise.resolve(
            Response.json({ reviewRevision: 7, blockingCount: 0, delivery: null }),
          );
        if (url.endsWith("/review-evidence"))
          return Promise.resolve(Response.json({ delivery: null }));
        return Promise.resolve(Response.json({}));
      });
    render(
      createElement(SessionDetailPageClient, {
        activity: null,
        initialData: data,
        initialFormattedArtifact: createElement("p", null, "Reviewed output"),
        initialFormattedArtifactKey: `${data.session.id}:product:id:artifact-1`,
      }),
    );
    expect(screen.getByText("Reviewed output")).toBeVisible();
    for (const name of ["Approve Product", "Request changes"]) {
      const decision = screen.getByRole("button", { name });
      expect(decision).toBeDisabled();
      fireEvent.click(decision);
    }
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/phase-action"))).toBe(false);
  });

  it("blocks ambiguous review and exposes recovery when current identity is unavailable", () => {
    const data = makeSessionDetailData();
    data.session.currentArtifactId = null;
    data.session.artifacts = [
      {
        id: "legacy-artifact",
        stageSlug: "product",
        version: 1,
        payload: "Old cached output",
        createdAt: data.session.updatedAt,
      },
    ];
    function RecoveryProbe() {
      const presentation = useSessionActivityPresentation();
      return createElement(
        "p",
        null,
        presentation?.reviewIdentityUnavailable ? "Retry recovery enabled" : "No recovery",
      );
    }
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
    render(
      createElement(SessionDetailPageClient, {
        activity: createElement(RecoveryProbe),
        initialData: data,
        initialFormattedArtifact: createElement("p", null, "Old cached output"),
        initialFormattedArtifactKey: `${data.session.id}:product:id:legacy-artifact`,
      }),
    );
    expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
    expect(screen.queryByText("Old cached output")).toBeNull();
    expect(screen.getByText(/couldn’t confirm the current artifact/i)).toBeTruthy();
    expect(screen.getByText("Retry recovery enabled")).toBeTruthy();
    // The evidence panel reads readiness; it must not fetch a review or mutation.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      `/api/sessions/${data.session.id}/review-evidence`,
    );
  });

  it("does not allow review of a different artifact with the same version", async () => {
    const data = makeSessionDetailData();
    data.session.currentArtifactId = "current-artifact";
    data.session.artifacts = [
      {
        id: "historical-artifact",
        stageSlug: "product",
        version: 1,
        payload: "Historical body",
        createdAt: data.session.updatedAt,
      },
      {
        id: "current-artifact",
        stageSlug: "product",
        version: 1,
        payload: "Current body",
        createdAt: data.session.updatedAt,
      },
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).includes("artifactId=historical-artifact")
        ? Response.json({
            artifact: {
              ...data.session.artifacts[0],
              sanitizedHtml: "<p>Historical formatted</p>",
            },
          })
        : Response.json({
            artifacts: data.session.artifacts.map((artifact) => ({
              ...artifact,
              authorLabel:
                artifact.id === "current-artifact" ? "Current author" : "Historical author",
              attempt: 1,
              changesRequested: false,
            })),
          }),
    );
    render(
      createElement(SessionDetailPageClient, {
        activity: null,
        initialData: data,
        initialFormattedArtifact: createElement("p", null, "Current formatted"),
        initialFormattedArtifactKey: `${data.session.id}:product:id:current-artifact`,
      }),
    );
    expect(screen.getByText("Current formatted")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve Product" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    fireEvent.click(await screen.findByRole("button", { name: /Version 1.*Historical author/i }));
    expect(await screen.findByText("Historical formatted")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    fireEvent.click(await screen.findByRole("button", { name: /Version 1.*Current author/i }));
    expect(screen.getByText("Current formatted")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve Product" })).toBeTruthy();
  });

  it("preserves the feedback dialog and draft when an optimistic rerun fails", async () => {
    const data = makeSessionDetailData();
    data.session.artifacts = [
      {
        stageSlug: "product",
        version: 1,
        payload: "Review this",
        id: "artifact-1",
        createdAt: data.session.updatedAt,
      },
    ];
    let finish!: (response: Response) => void;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("phase-action"))
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      if (String(input).includes("/reviews?"))
        return Response.json({
          reviewRevision: 7,
          submittedThreadRevisions: {},
          threads: [],
          nextCursor: null,
          counts: { total: 0, open: 0, blocking: 0 },
          viewer: { memberId: "member-1", canReview: true, readOnlyReason: null },
        });
      return Response.json({});
    });
    render(
      createElement(SessionDetailPageClient, {
        activity: null,
        initialData: data,
        initialFormattedArtifact: createElement("p", null, "Review this"),
        initialFormattedArtifactKey: `${data.session.id}:product:id:artifact-1`,
      }),
      { wrapper: OverlayProvider },
    );
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Feedback for Wallie" }), {
      target: { value: "Keep the keyboard focus visible." },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Queue rerun" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    const phaseCall = fetchMock.mock.calls.find(([path]) => String(path).includes("phase-action"));
    expect(phaseCall?.[0]).toBe(`/api/sessions/${data.session.id}/phase-action`);
    expect(JSON.parse(String(phaseCall?.[1]?.body))).toEqual({
      action: "reject",
      artifactId: "artifact-1",
      feedbackText: "Keep the keyboard focus visible.",
      feedbackSubmission: {
        requestId: expect.any(String),
        expectedReviewRevision: 7,
        selectedThreadIds: [],
      },
      stageId: "stage-1",
      version: 1,
    });
    expect(screen.getByRole("dialog", { name: "Request changes" })).toBeTruthy();
    expect(document.querySelector('[aria-label="Product artifact"]')).not.toBeNull();
    await act(async () => finish(Response.json({ error: "Try again" }, { status: 500 })));
    expect(
      (screen.getByRole("textbox", { name: "Feedback for Wallie" }) as HTMLTextAreaElement).value,
    ).toBe("Keep the keyboard focus visible.");
    expect(
      screen.getByRole("button", { name: "Retry same submission" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(
      "Rerun not confirmed.",
    );
  });

  it.each([
    { outcome: "success", exact: false, status: 200, workerStarted: false },
    { outcome: "success after early worker start", exact: false, status: 200, workerStarted: true },
    { outcome: "conflict", exact: false, status: 409, workerStarted: false },
    {
      outcome: "conflict from an exact review link",
      exact: true,
      status: 409,
      workerStarted: false,
    },
  ])(
    "keeps the same Rendered artifact mounted until rejection settles: $outcome",
    async ({ exact, status, workerStarted }) => {
      const { data, note, rendered, request, settle, target } = await queuePendingRejection(exact);
      const dialog = screen.getByRole("dialog", { name: "Request changes" });
      expect(within(dialog).getByRole("button", { name: "Queueing…" })).toBeDisabled();
      expect(screen.getByText("rejected")).toBeInTheDocument();
      expect(rendered).toBeInTheDocument();
      expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
      expect(document.getElementById("artifact-rendered-panel")).not.toBeNull();

      const phaseCalls = request.mock.calls.filter(([url]) =>
        String(url).endsWith("/phase-action"),
      );
      expect(phaseCalls).toHaveLength(1);
      expect(phaseCalls[0][0]).toBe(`/api/sessions/${data.session.id}/phase-action`);
      expect(JSON.parse(String(phaseCalls[0][1]?.body))).toEqual({
        action: "reject",
        artifactId: target.artifactId,
        stageId: target.stageId,
        version: target.artifactVersion,
        feedbackText: note,
        feedbackSubmission: {
          requestId: expect.any(String),
          expectedReviewRevision: target.reviewRevision,
          selectedThreadIds: [],
        },
      });

      if (workerStarted) {
        const { session } = data;
        await waitFor(() => expect(mocked.handlers.has("sessions")).toBe(true));
        act(() =>
          mocked.handlers.get("sessions")!({
            eventType: "UPDATE",
            new: {
              archived_at: null,
              created_at: session.createdAt,
              current_artifact_id: target.artifactId,
              current_artifact_version: target.artifactVersion,
              current_stage_id: target.stageId,
              id: session.id,
              linear_issue_id: session.linearIssueId,
              linear_issue_url: session.linearIssueUrl,
              number: session.number,
              phase_status: "in_progress",
              prompt_md: session.promptMd,
              rejection_count: 1,
              title: session.title,
              updated_at: "2026-06-07T12:01:00.000Z",
            },
          }),
        );
        expect(screen.getByText("in_progress")).toBeInTheDocument();
        expect(rendered).toBeInTheDocument();
        expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
        expect(document.getElementById("artifact-rendered-panel")).not.toBeNull();
        expect(within(dialog).getByRole("button", { name: "Queueing…" })).toBeDisabled();
      }

      if (status === 200) {
        await settle(
          Response.json({
            id: data.session.id,
            archivedAt: null,
            currentArtifactId: target.artifactId,
            artifactVersion: target.artifactVersion,
            currentStage: data.session.pipeline.stages[0],
            currentStageId: target.stageId,
            feedbackBatchId,
            revisionJobId: "job-1",
            revisionRunId: "run-1",
            revisionGeneration: "job-1",
            phaseStatus: "rejected",
            rejectionCount: 1,
            updatedAt: "2026-06-07T12:00:00.000Z",
          }),
        );
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.getByText("Previous artifact")).toBeVisible();
        expect(screen.getByText(workerStarted ? "in_progress" : "rejected")).toBeVisible();
        expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
      } else {
        await settle(
          Response.json({ code: "stale_version", error: "Review changed." }, { status }),
        );
        expect(screen.getByText("awaiting_review")).toBeInTheDocument();
        expect(rendered).toBeInTheDocument();
        expect(within(dialog).getByRole("alert")).toHaveTextContent(
          "The artifact or review changed.",
        );
        expect(within(dialog).getByRole("textbox", { name: "Feedback for Wallie" })).toHaveValue(
          note,
        );
        expect(within(dialog).getByRole("button", { name: "Queue rerun" })).toBeEnabled();
      }
    },
  );

  it("does not carry a pending rejection or its draft to another session", async () => {
    const { artifact, data, detail, settle, view } = await queuePendingRejection();
    const next = makeSessionDetailData();
    next.session.id = "33333333-3333-4333-8333-333333333333";
    next.session.number = data.session.number + 1;
    next.session.currentStageId = data.session.currentStageId;
    next.session.pipeline = data.session.pipeline;
    next.session.currentArtifactId = "different-artifact";
    next.session.currentArtifactVersion = artifact.version;
    next.session.artifacts = [{ ...artifact, id: next.session.currentArtifactId }];
    view.rerender(detail(next));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Review brief" })).toBeNull();
    expect(screen.getByRole("tabpanel", { name: "Rendered" })).toBeInTheDocument();
    await settle(Response.json({ error: "Old review changed." }, { status: 409 }));
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    await screen.findByText("No inline comments on this artifact yet.");
    expect(screen.getByRole("textbox", { name: "Feedback for Wallie" })).toHaveValue("");
    expect(screen.queryByText("Old review changed.")).toBeNull();
  });

  it("accepts an already committed feedback batch while refreshing its unreconciled session", async () => {
    const data = makeSessionDetailData();
    data.session.currentArtifactId = feedbackArtifactId;
    const accepted = watchFeedbackSubmission(data.session.id);
    data.session.artifacts = [
      {
        stageSlug: "product",
        version: 1,
        payload: "Review this",
        id: feedbackArtifactId,
        createdAt: data.session.updatedAt,
      },
    ];
    const calls: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).includes("/reviews?"))
        return Response.json({
          reviewRevision: 7,
          submittedThreadRevisions: {},
          threads: [
            {
              id: "thread-1",
              revision: 1,
              status: "open",
              kind: "discussion",
              anchor: { quote: "Review this" },
            },
          ],
          nextCursor: null,
          counts: { total: 1, open: 1, blocking: 0 },
          viewer: { memberId: "member-1", canReview: true, readOnlyReason: null },
        });
      if (String(input).includes("phase-action")) {
        calls.push(JSON.parse(String(init?.body)));
        return Response.json(
          {
            feedbackBatchId,
            revisionJobId: "job-1",
            revisionRunId: "run-1",
            revisionGeneration: "job-1",
            reconciliationRequired: true,
          },
          { status: 202 },
        );
      }
      return Response.json({});
    });
    render(
      createElement(SessionDetailPageClient, {
        activity: null,
        initialData: data,
        initialFormattedArtifact: createElement("p", null, "Review this"),
        initialFormattedArtifactKey: `${data.session.id}:product:id:${feedbackArtifactId}`,
      }),
      { wrapper: OverlayProvider },
    );
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include thread: Review this" }));
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Request changes" })).toBeNull(),
    );
    expect(calls).toHaveLength(1);
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      sessionId: data.session.id,
      artifactId: feedbackArtifactId,
      batchId: feedbackBatchId,
    });
    expect(calls[0]).toMatchObject({
      action: "reject",
      feedbackText: "",
      feedbackSubmission: { expectedReviewRevision: 7, selectedThreadIds: ["thread-1"] },
    });
    await waitFor(() => expect(mocked.refresh).toHaveBeenCalledOnce());
    expect(mocked.pushToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Changes queued.", tone: "success" }),
    );
    expect(mocked.pushToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not queue changes." }),
    );
  });

  it.each([
    { label: "with the session state", reconciled: true },
    { label: "while the session state is unavailable", reconciled: false },
  ])("accepts feedback saved after the budget ran out, $label", async ({ reconciled }) => {
    const data = makeSessionDetailData();
    data.session.currentArtifactId = feedbackArtifactId;
    data.session.artifacts = [
      {
        stageSlug: "product",
        version: 1,
        payload: "Review this",
        id: feedbackArtifactId,
        createdAt: data.session.updatedAt,
      },
    ];
    const accepted = watchFeedbackSubmission(data.session.id);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("/reviews?"))
        return Response.json({
          reviewRevision: 7,
          submittedThreadRevisions: {},
          threads: [],
          nextCursor: null,
          counts: { total: 0, open: 0, blocking: 0 },
          viewer: { memberId: "member-1", canReview: true, readOnlyReason: null },
        });
      if (!String(input).includes("phase-action")) return Response.json({});
      const receipt = { feedbackBatchId, executionExhausted: true };
      return reconciled
        ? Response.json({
            ...receipt,
            id: data.session.id,
            archivedAt: null,
            currentArtifactId: feedbackArtifactId,
            artifactVersion: 1,
            currentStageId: data.session.currentStageId,
            currentStage: data.session.pipeline.stages[0],
            phaseStatus: "rejected",
            rejectionCount: 1,
            updatedAt: "2026-06-07T12:00:00.000Z",
          })
        : Response.json({ ...receipt, reconciliationRequired: true }, { status: 202 });
    });
    function Phase() {
      const phase = useSessionActivityPresentation()?.currentStage.phaseStatus;
      return createElement("span", { "data-testid": "phase" }, phase);
    }
    render(
      createElement(SessionDetailPageClient, {
        activity: createElement(Phase),
        initialData: data,
        initialFormattedArtifact: createElement("p", null, "Review this"),
        initialFormattedArtifactKey: `${data.session.id}:product:id:${feedbackArtifactId}`,
      }),
      { wrapper: OverlayProvider },
    );
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    fireEvent.change(await screen.findByLabelText("Feedback for Wallie"), {
      target: { value: "Please revise this." },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Queue rerun" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    await waitFor(() => expect(mocked.pushToast).toHaveBeenCalled());

    expect(mocked.pushToast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        title: "Feedback saved.",
        description: "The execution budget is exhausted, so no rerun was queued.",
      }),
    );
    expect(screen.getByTestId("phase")).toHaveTextContent("rejected");
    expect(screen.queryByRole("dialog", { name: "Request changes" })).toBeNull();
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      sessionId: data.session.id,
      artifactId: feedbackArtifactId,
      batchId: feedbackBatchId,
    });
  });

  it.each([
    {
      label: "a normal accepted batch",
      action: "reject" as const,
      status: 200,
      batch: true,
      notifies: true,
    },
    {
      label: "a rejected submission",
      action: "reject" as const,
      status: 500,
      batch: true,
      notifies: false,
    },
    { label: "an approval", action: "approve" as const, status: 200, batch: true, notifies: false },
    {
      label: "a response without a batch receipt",
      action: "reject" as const,
      status: 200,
      batch: false,
      notifies: false,
    },
  ])(
    "publishes coverage invalidation only for accepted feedback: $label",
    async ({ action, status, batch, notifies }) => {
      const data = makeSessionDetailData();
      data.session.currentArtifactId = feedbackArtifactId;
      data.session.artifacts = [
        {
          stageSlug: "product",
          version: 1,
          payload: "Review this",
          id: feedbackArtifactId,
          createdAt: data.session.updatedAt,
        },
      ];
      const accepted = watchFeedbackSubmission(data.session.id);
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        if (String(input).includes("/reviews?"))
          return Response.json({
            reviewRevision: 7,
            submittedThreadRevisions: {},
            threads: [],
            nextCursor: null,
            counts: { total: 0, open: 0, blocking: 0 },
            viewer: { memberId: "member-1", canReview: true, readOnlyReason: null },
          });
        if (String(input).includes("phase-action"))
          return Response.json(
            {
              id: data.session.id,
              archivedAt: null,
              currentArtifactId: feedbackArtifactId,
              artifactVersion: 1,
              currentStageId: data.session.currentStageId,
              currentStage: data.session.pipeline.stages[0],
              phaseStatus: action === "reject" ? "rejected" : "approved",
              rejectionCount: 1,
              updatedAt: "2026-06-07T12:00:00.000Z",
              feedbackBatchId: batch ? feedbackBatchId : undefined,
              ...(batch
                ? { revisionJobId: "job-1", revisionRunId: "run-1", revisionGeneration: "job-1" }
                : {}),
              ...(status >= 400 ? { error: "Submission rejected." } : {}),
            },
            { status },
          );
        return Response.json({});
      });
      render(
        createElement(SessionDetailPageClient, {
          activity: null,
          initialData: data,
          initialFormattedArtifact: createElement("p", null, "Review this"),
          initialFormattedArtifactKey: `${data.session.id}:product:id:${feedbackArtifactId}`,
        }),
        { wrapper: OverlayProvider },
      );
      if (action === "approve")
        fireEvent.click(screen.getByRole("button", { name: "Approve Product" }));
      else {
        fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
        fireEvent.change(await screen.findByLabelText("Feedback for Wallie"), {
          target: { value: "Please revise this." },
        });
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "Queue rerun" })).toBeEnabled(),
        );
        fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
      }
      await waitFor(() =>
        expect(mocked.pushToast).toHaveBeenCalledWith(
          expect.objectContaining({
            title:
              status >= 400 || (action === "reject" && !batch)
                ? "Rerun not confirmed."
                : action === "reject"
                  ? "Changes queued."
                  : "Review approved.",
          }),
        ),
      );
      if (notifies)
        expect(accepted).toHaveBeenCalledExactlyOnceWith({
          sessionId: data.session.id,
          artifactId: feedbackArtifactId,
          batchId: feedbackBatchId,
        });
      else expect(accepted).not.toHaveBeenCalled();
    },
  );

  it("refreshes after a successful archive Undo has cleared its pending state", async () => {
    const data = makeSessionDetailData();
    const archivedAt = "2026-06-07T12:00:00.000Z";
    let finishUndo!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "DELETE") {
        return new Promise<Response>((resolve) => {
          finishUndo = resolve;
        });
      }
      return Response.json({
        id: data.session.id,
        archivedAt,
        phaseStatus: "awaiting_review",
        updatedAt: archivedAt,
      });
    });
    const view = render(
      createElement(SessionDetailPageClient, {
        canReview: true,
        activity: null,
        initialData: data,
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
      }),
    );
    await act(async () => fireEvent.click(view.getByRole("button", { name: "Archive session" })));
    const undo = mocked.pushToast.mock.calls.find(([toast]) => toast.action?.label === "Undo")?.[0]
      .action;
    expect(undo).toBeDefined();
    await act(async () => undo!.onClick());
    expect(
      (view.getByRole("button", { name: "Archive session" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(mocked.refresh).not.toHaveBeenCalled();
    mocked.refresh.mockImplementation(() => {
      expect(
        (view.getByRole("button", { name: "Archive session" }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });
    await act(async () =>
      finishUndo(
        Response.json({
          id: data.session.id,
          archivedAt: null,
          phaseStatus: "awaiting_review",
          updatedAt: "2026-06-07T12:01:00.000Z",
        }),
      ),
    );
    expect(mocked.refresh).toHaveBeenCalledTimes(1);
  });

  it("asks before stopping a queued rerun and Undo only unarchives", async () => {
    class ResizeObserverStub {
      disconnect() {}
      observe() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    const data = makeSessionDetailData();
    data.session.phaseStatus = "rejected";
    const archivedAt = "2026-06-07T12:00:00.000Z";
    const requests: Array<string | undefined> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!url.endsWith("/archive")) return Response.json({});
        requests.push(init?.method);
        return Response.json({
          id: data.session.id,
          archivedAt: init?.method === "DELETE" ? null : archivedAt,
          phaseStatus: "rejected",
          updatedAt: archivedAt,
        });
      }),
    );
    render(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionDetailPageClient, {
          activity: null,
          initialData: data,
          initialFormattedArtifact: null,
          initialFormattedArtifactKey: null,
          latestRun: {
            id: "queued-run",
            stageId: data.session.currentStageId,
            createdAt: data.session.updatedAt,
            updatedAt: data.session.updatedAt,
            status: "queued",
          },
        }),
      ),
    );
    const archive = screen.getByRole("button", { name: "Archive session" });
    fireEvent.click(archive);
    const confirmation = await screen.findByRole("alertdialog");
    expect(confirmation).toHaveAccessibleDescription(/Unarchiving won’t restart this run/);
    expect(requests).toEqual([]);
    const cancel = within(confirmation).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);
    await waitFor(() => expect(archive).toHaveFocus());
    expect(requests).toEqual([]);
    fireEvent.click(archive);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Stop work and archive" })),
    );
    expect(requests).toEqual(["POST"]);
    const undo = mocked.pushToast.mock.calls.find(([toast]) => toast.action?.label === "Undo")?.[0];
    expect(undo?.description).toMatch(/doesn’t restart the run/);
    await act(async () => undo?.action?.onClick());
    expect(requests).toEqual(["POST", "DELETE"]);
    expect(screen.getByRole("button", { name: "Archive session" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
  });

  it("reconciles recovered snapshots without overwriting newer session state", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const data = makeSessionDetailData();
    const element = (value: SessionReviewData, canReview = true) =>
      createElement(SessionDetailPageClient, {
        canReview,
        activity: null,
        initialData: value,
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
      });
    const view = render(element(data));
    const fresh = {
      ...data,
      session: { ...data.session, title: "Recovered title", updatedAt: "2026-06-07T12:00:00.000Z" },
    };
    await act(async () => view.rerender(element(fresh)));
    expect(view.getByRole("heading", { level: 1 }).textContent).toBe("Recovered title");
    await act(async () => view.rerender(element({ ...data, session: { ...data.session } }, false)));
    expect(view.queryByRole("button", { name: /^Approve / })).toBeNull();
    expect(view.getByRole("heading", { level: 1 }).textContent).toBe("Recovered title");
    const withPr = {
      ...fresh,
      session: {
        ...fresh.session,
        phaseStatus: "approved" as const,
        pullRequests: [
          {
            id: "recovered-pr",
            pullRequestNumber: 99,
            pullRequestUrl: "https://github.com/acme/app/pull/99",
          },
        ],
      },
    };
    await act(async () => view.rerender(element(withPr)));
    expect(view.getByRole("link", { name: /Open PR #99/ }).getAttribute("href")).toBe(
      "https://github.com/acme/app/pull/99",
    );
  });

  it("preserves a live PR during a tracked refresh and accepts a later quiet deletion", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    let finish!: () => void;
    mocked.refresh.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    function RefreshTrigger() {
      const { refresh } = useSessionRefresh();
      return createElement("button", { onClick: refresh }, "Refresh test");
    }
    const data = makeSessionDetailData();
    data.session.phaseStatus = "approved";
    const element = (value: SessionReviewData) =>
      createElement(SessionDetailPageClient, {
        activity: createElement(RefreshTrigger),
        initialData: value,
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
      });
    const view = render(element(data));
    await waitFor(() => expect(mocked.handlers.has("session_pull_requests")).toBe(true));
    fireEvent.click(view.getByText("Refresh test"));
    act(() =>
      mocked.handlers.get("session_pull_requests")!({
        eventType: "INSERT",
        new: {
          id: "live-pr",
          pull_request_number: 42,
          pull_request_url: "https://github.com/acme/app/pull/42",
          updated_at: "2026-06-07T12:00:00.000Z",
        },
      }),
    );
    await act(async () => {
      view.rerender(element({ ...data, session: { ...data.session } }));
      finish();
    });
    expect(view.getByRole("link", { name: /Open PR #42/ })).toBeTruthy();
    fireEvent.click(view.getByText("Refresh test"));
    await act(async () => {
      view.rerender(element({ ...data, session: { ...data.session } }));
      finish();
    });
    expect(view.queryByRole("link", { name: /Open PR #42/ })).toBeNull();
  });

  it("reveals the top pull request banner when a live PR arrives during review", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const data = makeSessionDetailData();
    const view = render(
      createElement(SessionDetailPageClient, {
        activity: null,
        initialData: data,
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
      }),
    );
    await waitFor(() => expect(mocked.handlers.has("session_pull_requests")).toBe(true));
    expect(view.queryByRole("heading", { name: "Pull request ready" })).toBeNull();

    act(() => {
      mocked.handlers.get("session_pull_requests")!({
        eventType: "INSERT",
        new: {
          id: "live-pr",
          pull_request_number: 42,
          pull_request_url: "https://github.com/acme/app/pull/42",
          updated_at: "2026-06-07T12:00:00.000Z",
        },
      });
    });
    expect(view.getByRole("link", { name: /Open PR #42/ })).toHaveAttribute(
      "href",
      "https://github.com/acme/app/pull/42",
    );

    act(() => {
      mocked.handlers.get("session_pull_requests")!({
        eventType: "DELETE",
        old: {
          id: "live-pr",
          pull_request_number: 42,
          pull_request_url: "https://github.com/acme/app/pull/42",
          updated_at: "2026-06-07T12:00:00.000Z",
        },
      });
    });
    expect(view.queryByRole("link", { name: /Open PR #42/ })).toBeNull();
  });

  it("shows completion only after terminal approval, with each result link", () => {
    const data = makeSessionDetailData();
    data.session.pullRequests = [
      { id: "pr-1", pullRequestNumber: 12, pullRequestUrl: "https://github.com/acme/app/pull/12" },
      { id: "pr-2", pullRequestNumber: 13, pullRequestUrl: "https://github.com/acme/app/pull/13" },
    ];
    const beforeApproval = renderDetail({ data });
    expect(beforeApproval).not.toContain("Session complete");
    expect(beforeApproval).toContain('aria-label="Pull request"');
    expect(beforeApproval).toContain("Pull request ready");
    expect(beforeApproval).toContain("Open PR #12");
    expect(beforeApproval).toContain("Open PR #13");

    data.session.archivedAt = "2026-06-07T12:00:00Z";
    const archived = renderDetail({ data });
    expect(archived).not.toContain("Session complete");
    expect(archived).toContain("Pull request linked");
    expect(archived).toContain("This session was archived before completion.");

    data.session.phaseStatus = "approved";
    const html = renderDetail({ data });
    expect(html).toContain("Session complete");
    expect(html).toContain("Open PR #12");
    expect(html).toContain("Open PR #13");
    expect(html).not.toContain('aria-label="Pull request"');
    expect(html.match(/Open PR #12/g)).toHaveLength(1);
    expect(html).not.toContain("Review controls are closed");
    expect(html).not.toContain("sticky bottom-0");
  });

  it("points to stage outputs for completed pipelines without a PR", () => {
    const data = makeSessionDetailData();
    data.session.phaseStatus = "approved";
    const html = renderDetail({ data });
    expect(html).toContain("The final stage is approved.");
    expect(html).not.toContain("Check GitHub");
    expect(html).toContain("No pull request is linked to this session.");
    expect(html).not.toContain("Open pull request");
  });

  it("merges an authoritative stage snapshot that was absent from the initial pipeline", () => {
    const data = makeSessionDetailData();

    const next = reconcilePhaseMutationResult(data.session, {
      archivedAt: null,
      artifactVersion: 0,
      currentStage: {
        description: "A stage added while the detail page was open",
        id: "stage-2",
        name: "Build",
        position: 1,
        slug: "build",
      },
      currentStageId: "stage-2",
      id: data.session.id,
      phaseStatus: "in_progress",
      rejectionCount: 0,
      updatedAt: "2026-06-07T12:00:00.000Z",
    });

    expect(next.currentStageId).toBe("stage-2");
    expect(next.currentStageSlug).toBe("build");
    expect(next.pipeline.stages).toContainEqual(
      expect.objectContaining({ id: "stage-2", slug: "build" }),
    );
  });

  it("uses the full title itself as the edit affordance", () => {
    const html = renderDetail();
    const headingMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);

    expect(headingMatch).not.toBeNull();
    expect(headingMatch?.[1]).toContain("<button");
    expect(headingMatch?.[1]).toContain("Editable Session</button>");
    expect(html).not.toContain('aria-label="Edit title for session #7"');
    expect(html).not.toContain('aria-label="Session #7 title"');
    expect(html).not.toContain("Save title");
    expect(html).not.toContain("Cancel title edit");
  });

  it("gives the title full width below the breadcrumb and archive actions from sm", () => {
    const data = makeSessionDetailData();
    data.session.title =
      "A deliberately long session title that must wrap in full without displacing archive actions";
    const html = renderDetail({ data });
    const headerMatch = html.match(/<header class="([^"]+)">([\s\S]*?)<\/header>/);

    expect(headerMatch).not.toBeNull();
    expect(headerMatch?.[2]?.indexOf("Archive")).toBeLessThan(
      headerMatch?.[2]?.indexOf("<h1") ?? 0,
    );
    expect(headerMatch?.[2]).toContain(data.session.title);
    expect(headerMatch?.[2]).toContain('aria-label="Archive session"');
    const title = headerMatch?.[2]?.match(/<h1[\s\S]*?<\/h1>/)?.[0] ?? "";
    expect(title).toContain(data.session.title);
    // Phones clamp the compact title to two lines; from sm it always wraps in full.
    expect(title.replace(/max-sm:line-clamp-2/g, "")).not.toMatch(
      /line-clamp|overflow-hidden|truncate/,
    );
    expect(headerMatch?.[1]).toContain("sm:grid-cols-[minmax(0,1fr)_auto]");
    expect(headerMatch?.[2]).toMatch(/sm:col-span-2[^"]*sm:row-start-2/);
  });

  it("shows the session number, current stage status and a Details sheet control on the phone meta line", () => {
    const html = renderDetail();
    const document = new DOMParser().parseFromString(html, "text/html");
    const meta = document.querySelector("header p.truncate");
    expect(meta?.textContent).toBe("#7 · Product · Awaiting review");
    const details = document.querySelector('header button[aria-haspopup="dialog"]');
    expect(details?.textContent).toBe("Details");
    expect(details?.getAttribute("aria-expanded")).toBe("false");
    expect(details?.className).toContain("sm:hidden");
    expect(details?.className).toContain("min-h-11");
    // The sheet body is loaded on first open, not rendered up front.
    expect(html).not.toContain("No pull request linked");
    const links = [...document.querySelectorAll('a[href="#session-context"]')];
    expect(links.map((link) => link.textContent)).toEqual(["Session context"]);
    expect(links[0]?.className).toContain("max-sm:hidden");
    expect(
      links[0]?.parentElement?.querySelector('nav[aria-label="Pipeline stages"]'),
    ).not.toBeNull();
  });

  it("renders the header Archive control as a compact icon button", () => {
    const html = renderDetail();
    const document = new DOMParser().parseFromString(html, "text/html");
    const archive = document.querySelector('header button[aria-label="Archive session"]');

    expect(archive).not.toBeNull();
    expect(archive?.className.split(/\s+/)).toContain("ui-icon-button");
    expect(archive?.className.split(/\s+/)).not.toContain("ui-button");
    expect(archive?.textContent?.trim()).toBe("");
    expect(archive?.querySelector("[data-action-label]")).toBeNull();
    expect(archive?.innerHTML).not.toContain(">Archive<");
    expect(html).not.toContain('idle="Archive"');
  });

  it.each([
    ["Sessions", "/w/acme/sessions", undefined],
    [
      "Inbox",
      "/w/acme/inbox?factory=all&scope=archived",
      { href: "/w/acme/inbox?factory=all&scope=archived", label: "Inbox" },
    ],
  ] as const)(
    "renders %s as a breadcrumb link with a decorative arrow and the current session",
    (label, href, browseReturn) => {
      const document = new DOMParser().parseFromString(renderDetail({ browseReturn }), "text/html");
      const breadcrumb = document.querySelector('nav[aria-label="Breadcrumb"]');
      const backLink = breadcrumb?.querySelector("a");
      expect(backLink?.getAttribute("href")).toBe(href);
      expect(backLink?.textContent).toBe(label);
      expect(backLink?.querySelector('svg[aria-hidden="true"] path')).toBeTruthy();
      expect(breadcrumb?.querySelector('[aria-current="page"]')?.textContent).toBe("#7");
      expect(breadcrumb?.querySelector(':scope > [aria-hidden="true"]')?.textContent).toBe("/");
    },
  );

  it("keeps creator and creation time in session context while factory scope stays in the header", () => {
    const data = makeSessionDetailData();
    data.creatorDisplayName = "Ada Lovelace";
    data.factoryName = "Delivery factory";
    const html = renderDetail({ data });

    const document = new DOMParser().parseFromString(html, "text/html");
    const context = document.getElementById("session-context");
    expect(context?.textContent).toContain("Ada Lovelace");
    expect(context?.querySelector("time")?.dateTime).toBe("2026-06-07T10:00:00.000Z");
    expect(document.querySelector("header")?.textContent).toContain("Factory: Delivery factory");
    expect(html).toContain("Created");
    expect(html).toContain('dateTime="2026-06-07T10:00:00.000Z"');
    expect(html).toContain(">2026-06-07 10:00 UTC</time>");
    expect(html).toContain("Original request");
    expect(html).toContain("acme/app");
    expect(html).toContain("Factory: ");
    expect(html).toContain("Delivery factory");
  });

  it("names the next selected stage without claiming to start it", () => {
    const data = makeSessionDetailData();
    data.session.pipeline.stages.push({
      id: "custom-stage",
      slug: "security-check",
      name: "Security check",
      description: "Review security",
      position: 10,
    });
    const html = renderDetail({ data });
    expect(html).toContain("Approve Product");
    expect(html).not.toContain("Approve &amp; start Security check");
    expect(html).toContain("Approval queues Security check.");
  });

  it("keeps the artifact before the decision, followed by run history and session context", () => {
    const html = renderDetail();
    const document = new DOMParser().parseFromString(html, "text/html");
    const artifact = document.querySelector('section[aria-label="Product artifact"]')!;
    const decision = document.getElementById("session-review-decision")!;
    const body = artifact.querySelector('[aria-label="Artifact tools"]')!;
    const runs = document.getElementById("session-run-activity")!;
    const context = document.getElementById("session-context")!;
    expect(decision.textContent).toContain("Request changes");
    expect(decision.querySelector('[aria-label="Approve Product"]')?.textContent?.trim()).toMatch(
      /Approve$/,
    );
    expect(body.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(decision.compareDocumentPosition(runs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(runs.compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(artifact.contains(decision)).toBe(true);
    expect(artifact.contains(context)).toBe(false);
    expect(document.querySelector('a[href="#session-context"]')?.textContent).toBe(
      "Session context",
    );
    expect(html).not.toContain('aria-label="Current execution"');
  });

  it("shows run history below a reviewable artifact with a section heading", () => {
    const html = renderDetail({ activity: createElement("div", null, "Loaded run activity") });
    const document = new DOMParser().parseFromString(html, "text/html");
    const runs = document.querySelector('section[aria-label="Session runs"]')!;
    expect(runs.querySelector("h2")?.textContent).toBe("Run history");
    expect(runs.querySelector("summary")).toBeNull();
    expect(runs.textContent).toContain("Loaded run activity");
    expect(html.indexOf('aria-label="Session runs"')).toBeGreaterThan(
      html.indexOf("Product artifact"),
    );
  });

  it("keeps the review surface rendered when activity is deferred", () => {
    const data = makeSessionDetailData();
    data.session.artifacts = [
      {
        createdAt: "2026-06-07T10:30:00.000Z",
        id: "artifact-1",
        payload: "# Rendered artifact",
        stageSlug: "product",
        version: 1,
      },
    ];
    const html = renderDetail({
      activity: createElement("div", null, "Couldn’t load run history"),
      data,
      initialFormattedArtifact: createElement("article", null, "Rendered artifact"),
      initialFormattedArtifactKey: "11111111-1111-4111-8111-111111111111:product:id:artifact-1",
    });

    expect(html).toContain("Editable Session");
    expect(html).toContain("Product artifact");
    expect(html).toContain("Rendered artifact");
    expect(html).toContain("Request changes");
    expect(html).toContain("Approve Product");
  });

  it("shows stop run while generating", () => {
    const data = makeSessionDetailData();
    data.session.phaseStatus = "in_progress";
    data.session.pipeline.stages = [
      {
        description: "Shape the approach",
        id: "stage-0",
        name: "Plan",
        position: 0,
        slug: "plan",
      },
      ...data.session.pipeline.stages,
      {
        description: "Ship the change",
        id: "stage-2",
        name: "Land",
        position: 2,
        slug: "land",
      },
    ];
    data.session.phaseCompletions = [
      { completedAt: "2026-06-07T10:30:00.000Z", stageSlug: "plan" },
    ];
    const html = renderDetail({
      data,
      activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
    });

    expect(html).toContain(">Plan</span>");
    expect(html).toContain(">Product</span>");
    expect(html).toContain(">Land</span>");
    expect(html).not.toContain("Product artifact");
    expect(html).not.toContain("Waiting for this stage’s artifact");
    expect(html).toContain("Stop run");
    expect(html).toContain("ui-button text-danger");
    expect(html.indexOf("Stop run")).toBeGreaterThan(html.indexOf('aria-label="Archive session"'));
    const document = new DOMParser().parseFromString(html, "text/html");
    const archive = document.querySelector('header button[aria-label="Archive session"]');
    expect(archive?.className.split(/\s+/)).toContain("ui-icon-button");
    expect(archive?.textContent?.trim()).toBe("");
    expect(html).not.toContain("Wallie is generating this stage’s artifact.");
    expect(html).not.toContain("sticky bottom-0");
    expect(html).not.toContain("Request changes");
    expect(html).not.toContain("data-status=");
    expect(html).toContain("In progress");
    expect(html).toContain("Completed");
    expect(html).toContain("Upcoming");
  });

  it("shows an explicit completed reason", () => {
    const data = makeSessionDetailData();
    data.session.phaseStatus = "approved";
    const html = renderDetail({ data });
    expect(html).toContain("Session complete");
    expect(html).not.toContain("Request changes");
  });

  it("shows an explicit archived reason", () => {
    const data = makeSessionDetailData();
    data.session.archivedAt = "2026-07-01T00:00:00.000Z";
    const html = renderDetail({ data });
    const document = new DOMParser().parseFromString(html, "text/html");
    const unarchive = [...document.querySelectorAll("#session-context button")].find((button) =>
      button.textContent?.includes("Unarchive"),
    );
    expect(html).toContain("This archived session is read-only.");
    expect(document.querySelector('header [data-status="archived"]')).toBeNull();
    expect(html).not.toContain("Request changes");
    expect(document.getElementById("session-review-decision")).toBeNull();
    expect(unarchive).toBeDefined();
    expect(unarchive?.className.split(/\s+/)).toContain("ui-button");
    expect(unarchive?.textContent).toContain("Unarchive");
    expect(document.querySelector('header button[aria-label="Archive session"]')).toBeNull();
  });

  it("keeps Request changes when the viewer cannot approve", () => {
    const html = renderDetail({ canReview: false });
    expect(html).toContain("Request changes");
    expect(html).toContain("You can request changes. A stage approver must approve.");
    expect(html).not.toContain("Approve Product");
  });

  it("shows an explicit read-only reason when the stage is not ready for review", () => {
    const data = makeSessionDetailData();
    data.session.phaseStatus = "rejected";
    const html = renderDetail({ data });
    expect(html).toContain("Earlier output · not ready for review");
    expect(html).not.toContain("Product artifact");
    expect(html).not.toContain("Request changes");
  });

  it("keeps the original request collapsed by default in session context", () => {
    const html = renderDetail();
    const document = new DOMParser().parseFromString(html, "text/html");
    const original = [...document.querySelectorAll("#session-context button")].find(
      (button) => button.textContent === "Original request",
    );
    expect(original?.getAttribute("aria-expanded")).toBe("false");
    expect(html).toContain("Original request");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Collapsed — expand");
    expect(html).not.toContain("Build the title editor");
  });
});

it("replays an unconfirmed exact clarification answer and keeps approval closed", async () => {
  const initial = makeSessionDetailData();
  const stageId = "44444444-4444-4444-8444-444444444444";
  const clarificationId = "55555555-5555-4555-8555-555555555555";
  initial.session.pipeline.stages[0].id = stageId;
  initial.session.currentStageId = stageId;
  initial.session.specificationStageId = stageId;
  initial.session.currentArtifactId = feedbackArtifactId;
  const artifact = {
    id: feedbackArtifactId,
    createdAt: initial.session.updatedAt,
    stageSlug: "product",
    version: 1,
    payload: "Initial specification",
    sanitizedHtml: "<p>Initial specification</p>",
  };
  initial.session.artifacts = [artifact];
  const clarification = {
    id: clarificationId,
    artifactId: feedbackArtifactId,
    artifactVersion: 1,
    reviewRevision: 7,
    question: "Which region should launch first?",
    status: "pending",
    executionExhausted: false,
  };
  const attempts: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/specification") && init?.method === "POST") {
        attempts.push(String(init.body));
        return attempts.length === 1
          ? new Response(null, { status: 502 })
          : Response.json({
              clarificationId,
              feedbackBatchId,
              jobId: "66666666-6666-4666-8666-666666666666",
              runId: "77777777-7777-4777-8777-777777777777",
              executionExhausted: false,
              replayed: true,
            });
      }
      if (url.endsWith("/specification"))
        return Response.json({
          stageId,
          artifactId: feedbackArtifactId,
          artifactVersion: 1,
          reviewable: true,
          clarification,
        });
      if (url.includes("/artifacts")) return Response.json({ artifact });
      return new Response(null, { status: 404 });
    }),
  );

  render(
    createElement(SessionDetailPageClient, {
      activity: null,
      initialData: initial,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
    }),
  );

  expect(screen.getByRole("region", { name: "Specification" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Versions" })).toBeVisible();
  expect(await screen.findByRole("heading", { name: "Clarification needed" })).toBeVisible();
  expect(screen.getByText(clarification.question)).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();

  const input = screen.getByRole("textbox", { name: "Your answer" });
  const toolbar = screen.getByRole("group", { name: "Specification tools" });
  expect(input.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: "  Start in Europe.  " } });
  fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
  expect(
    await screen.findByText(
      "Answer not confirmed. Retry without changing it to resend the same answer.",
    ),
  ).toBeVisible();
  expect(input).toHaveValue("  Start in Europe.  ");
  fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

  expect(await screen.findByRole("heading", { name: "Clarification answered" })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toBe(attempts[0]);
  expect(JSON.parse(attempts[0])).toMatchObject({
    clarificationId,
    artifactId: feedbackArtifactId,
    artifactVersion: 1,
    reviewRevision: 7,
    answer: "Start in Europe.",
  });
  expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
  // The accepted answer requests a route refresh from a passive effect.
  await waitFor(() => expect(mocked.refresh).toHaveBeenCalled());
});

it("waits for an authoritative current specification before offering approval", async () => {
  const initial = makeSessionDetailData();
  const stageId = "44444444-4444-4444-8444-444444444444";
  initial.session.pipeline.stages[0].id = stageId;
  initial.session.currentStageId = stageId;
  initial.session.specificationStageId = stageId;
  initial.session.currentArtifactId = feedbackArtifactId;
  const artifact = {
    id: feedbackArtifactId,
    createdAt: initial.session.updatedAt,
    stageSlug: "product",
    version: 1,
    payload: "Review this specification",
    sanitizedHtml: "<p>Review this specification</p>",
  };
  initial.session.artifacts = [artifact];
  const exact = {
    stageId,
    artifactId: feedbackArtifactId,
    artifactVersion: 1,
    reviewable: true,
    clarification: null,
  };
  const states = [
    { ...exact, artifactId: "55555555-5555-4555-8555-555555555555", artifactVersion: 2 },
    { ...exact, reviewable: false },
    exact,
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/specification")) return Response.json(states.shift());
      if (url.includes("/artifacts")) return Response.json({ artifact });
      return new Response(null, { status: 404 });
    }),
  );

  render(
    createElement(SessionDetailPageClient, {
      activity: null,
      initialData: initial,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
    }),
  );
  for (let refresh = 0; refresh < 2; refresh++) {
    expect(await screen.findByText("Couldn’t check this clarification.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh clarification" }));
  }
  expect(await screen.findByRole("button", { name: "Approve Product" })).toBeEnabled();
  await waitFor(() => expect(mocked.refresh).toHaveBeenCalled());
});

it("shows an accepted budget exhaustion after reloading the parked specification", async () => {
  const initial = makeSessionDetailData();
  const stageId = "44444444-4444-4444-8444-444444444444";
  initial.session.pipeline.stages[0].id = stageId;
  initial.session.currentStageId = stageId;
  initial.session.specificationStageId = stageId;
  initial.session.currentArtifactId = feedbackArtifactId;
  initial.session.phaseStatus = "rejected";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (!url.endsWith("/specification")) return new Response(null, { status: 404 });
      return Response.json({
        stageId,
        artifactId: feedbackArtifactId,
        artifactVersion: 1,
        reviewable: false,
        clarification: {
          id: "55555555-5555-4555-8555-555555555555",
          artifactId: feedbackArtifactId,
          artifactVersion: 1,
          reviewRevision: 7,
          question: "Which region should launch first?",
          status: "answered",
          executionExhausted: true,
        },
      });
    }),
  );
  function RunRetryPolicy() {
    return createElement("span", null, useSessionActivityPresentation()?.retryUnavailableReason);
  }
  render(
    createElement(SessionDetailPageClient, {
      activity: createElement(RunRetryPolicy),
      initialData: initial,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
    }),
  );

  expect(
    await screen.findByText(
      "The execution budget is exhausted. No specification revision was queued.",
    ),
  ).toBeVisible();
  expect(screen.getByText("The specification’s execution budget is exhausted.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
  expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
});

it("does not promise automatic archival for a Linear-linked manual-merge workflow", () => {
  mocked.prMerge = { mergesOnFinalApproval: false, request: null };
  const data = makeSessionDetailData();
  data.session.linearIssueId = "TEAM-123";
  const html = renderDetail({ data });
  expect(html).toContain(
    "Approval completes this session and may archive it. It doesn’t merge or deploy.",
  );
  expect(html).not.toContain("completes and archives");
});

it("describes final approval from the server's merge answer, and promises nothing before it", () => {
  const unknown = renderDetail();
  expect(unknown).toContain("Approval completes this session and may archive it.");
  expect(unknown).not.toContain("merge or deploy");
  expect(unknown).not.toContain("squash-merges");

  mocked.prMerge = { mergesOnFinalApproval: false, request: null };
  expect(renderDetail()).toContain("It doesn’t merge or deploy.");

  mocked.prMerge = { mergesOnFinalApproval: true, request: null };
  const merges = renderDetail();
  expect(merges).toContain("squash-merges its pull request at the reviewed commit");
  expect(merges).toContain("Approve and merge");
});

it("discovers an artifact completed during a subscription outage without a route refresh", async () => {
  const initial = makeSessionDetailData();
  initial.session.phaseStatus = "in_progress";
  initial.session.currentArtifactVersion = 0;
  const incoming = makeSessionDetailData();
  const artifact = {
    id: "artifact-1",
    createdAt: "2026-06-07T12:00:00.000Z",
    stageSlug: "product",
    version: 1,
    payload: "Artifact saved while offline",
    sanitizedHtml: "<p>Artifact saved while offline</p>",
  };
  incoming.session.updatedAt = artifact.createdAt;
  incoming.session.artifacts = [artifact];
  mocked.rpc.mockImplementation((name: string) => ({
    abortSignal: () =>
      Promise.resolve({
        data: name === "get_session_prompt_attachments" ? [] : incoming,
        error: null,
      }),
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string) =>
        new Response(
          JSON.stringify(
            url.includes("/artifacts")
              ? { artifact }
              : {
                  stageId: incoming.session.currentStageId,
                  canApprove: true,
                  hasFailedRun: false,
                  failedStageSlug: null,
                },
          ),
        ),
    ),
  );
  mocked.refresh.mockClear();
  render(
    createElement(SessionDetailPageClient, {
      activity: null,
      initialData: initial,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
    }),
  );
  await waitFor(() =>
    expect(mocked.statuses.has(`session-detail:${initial.session.id}`)).toBe(true),
  );
  act(() => mocked.statuses.get(`session-detail:${initial.session.id}`)?.("CHANNEL_ERROR"));
  await waitFor(() => expect(screen.getByText("Artifact saved while offline")).toBeTruthy());
  expect(screen.getByRole("button", { name: "Approve Product" })).toBeTruthy();
  expect(mocked.refresh).not.toHaveBeenCalled();
  expect(mocked.rpc).toHaveBeenCalledWith("get_session_detail_page", {
    target_session_number: 7,
    target_workspace_slug: "acme",
  });
});

it.each([null, { access: { hasAnyWorkspace: false } }, { access: { hasAnyWorkspace: true } }])(
  "leaves the stale detail page when recovery returns %j",
  async (payload) => {
    const initial = makeSessionDetailData();
    mocked.rpc.mockImplementation((name: string) => ({
      abortSignal: () =>
        Promise.resolve({
          data: name === "get_session_prompt_attachments" ? [] : payload,
          error: null,
        }),
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          stageId: initial.session.currentStageId,
          canApprove: true,
          hasFailedRun: false,
        }),
      ),
    );
    mocked.router.replace.mockClear();
    const view = render(
      createElement(SessionDetailPageClient, {
        activity: null,
        initialData: initial,
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
      }),
    );
    await waitFor(() =>
      expect(mocked.statuses.has(`session-detail:${initial.session.id}`)).toBe(true),
    );
    act(() => mocked.statuses.get(`session-detail:${initial.session.id}`)?.("CHANNEL_ERROR"));
    await waitFor(() => expect(mocked.router.replace).toHaveBeenCalledWith("/w/acme/sessions"));
    view.unmount();
    vi.unstubAllGlobals();
  },
);

it("waits for matching stage data before enabling recovered approval permissions", async () => {
  vi.useFakeTimers();
  const initial = makeSessionDetailData();
  let incoming = initial;
  mocked.rpc.mockImplementation((name: string) => ({
    abortSignal: () =>
      Promise.resolve({
        data: name === "get_session_prompt_attachments" ? [] : incoming,
        error: null,
      }),
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        stageId: "stage-2",
        canApprove: true,
        hasFailedRun: false,
        failedStageSlug: null,
      }),
    ),
  );
  render(
    createElement(SessionDetailPageClient, {
      activity: null,
      canReview: false,
      initialData: initial,
      initialFormattedArtifact: null,
      initialFormattedArtifactKey: null,
    }),
  );
  await act(async () => {});
  expect(mocked.statuses.has(`session-detail:${initial.session.id}`)).toBe(true);
  act(() => mocked.statuses.get(`session-detail:${initial.session.id}`)?.("CHANNEL_ERROR"));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
  expect(screen.getByRole("region", { name: "Product artifact" })).toBeTruthy();

  incoming = makeSessionDetailData();
  incoming.session.currentStageId = "stage-2";
  incoming.session.currentStageSlug = "build";
  incoming.session.updatedAt = "2026-06-07T12:00:00.000Z";
  incoming.session.pipeline.stages.push({
    id: "stage-2",
    slug: "build",
    name: "Build",
    description: "Build the change",
    position: 1,
  });
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByRole("region", { name: "Build artifact" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Approve Build" })).toBeTruthy();
});

it("renders queued startup before activity loads and retains it across a stale page refresh", () => {
  const data = makeSessionDetailData();
  data.session.phaseStatus = "rejected";
  const run = {
    id: "rerun",
    stageId: "stage-1",
    status: "queued" as const,
    createdAt: "2026-06-07T12:01:00.000Z",
    updatedAt: "2026-06-07T12:01:00.000Z",
  };
  const props = {
    activity: null,
    initialData: data,
    latestRun: run,
    failedStageSlug: "product",
    hasFailedRun: true,
    initialFormattedArtifact: null,
    initialFormattedArtifactKey: null,
  };
  // Server HTML is already correct before effects or the deferred activity mount.
  const html = renderToStaticMarkup(createElement(SessionDetailPageClient, props));
  expect(html).toContain('aria-label="Product: Queued"');
  expect(html).not.toContain('aria-label="Product: Failed"');
  const view = render(createElement(SessionDetailPageClient, props));
  const assertQueued = () => {
    const button = screen.getByRole("button", { name: "Product: Queued" });
    expect(button).toHaveAttribute("aria-current", "step");
    expect(button.querySelector('[aria-hidden="true"]')).toHaveTextContent("1");
  };
  assertQueued();
  view.rerender(
    createElement(SessionDetailPageClient, {
      ...props,
      initialData: { ...data, session: { ...data.session } },
      latestRun: {
        ...run,
        id: "old-error",
        status: "error",
        createdAt: data.session.createdAt,
        updatedAt: data.session.updatedAt,
      },
    }),
  );
  assertQueued();
});
