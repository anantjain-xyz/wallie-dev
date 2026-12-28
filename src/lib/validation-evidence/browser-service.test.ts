import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { upload } = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/workspaces/resource-operations", () => ({ uploadWorkspaceObject: upload }));

import { browserVerificationPlanSchema } from "./browser-contract";
import { recordBrowserVerification } from "./browser-service";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const runId = "10000000-0000-4000-8000-000000000002";
const browserSessionId = "10000000-0000-4000-8000-000000000003";
const scope = "10000000-0000-4000-8000-000000000004/capture";
const videoScope = "10000000-0000-4000-8000-000000000004/record_video";
const operationId = "10000000-0000-4000-8000-000000000005";
const screenshot = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC",
  "base64",
);
const identity = {
  runId,
  attemptCount: 3,
  commitSha: "a".repeat(40),
  treeSha: "b".repeat(40),
};
const plan = browserVerificationPlanSchema.parse([
  {
    key: "inbox",
    path: "/fixtures/inbox",
    timeoutSeconds: 5,
    interactions: [],
    regionTestId: "inbox-demo",
    excludedTestIds: [],
    evidence: [
      { kind: "screenshot", required: true },
      { kind: "video", required: false },
    ],
  },
]);
const captureScreenshot = vi.fn();
const result = {
  status: "captured",
  identity,
  browserSessionId,
  path: plan[0].path,
  bytes: screenshot,
};

function fixtures(overrides?: {
  authorizationFails?: boolean;
  current?: boolean;
  scope?: string;
  sourceMatches?: boolean;
  settlementFails?: boolean;
}) {
  const rpc = vi.fn((name: string) => {
    const isAuthorization = name.startsWith("authorize_session_browser_");
    const authorizationFails = isAuthorization && overrides?.authorizationFails;
    const pending = Promise.resolve({
      data: isAuthorization && !authorizationFails ? (overrides?.current ?? true) : null,
      error: authorizationFails
        ? { code: "57014" }
        : name === "record_session_browser_media_verification" && overrides?.settlementFails
          ? { code: "PT409" }
          : null,
    });
    return Object.assign(pending, { abortSignal: () => pending });
  });
  const input = {
    admin: { rpc } as never,
    workspaceId,
    plan,
    identity,
    approvedToolIds: [overrides?.scope ?? scope],
    sourceMatches: overrides?.sourceMatches ?? true,
    runtime: { approvalScopeId: scope, captureScreenshot },
  };
  return { rpc, input };
}

beforeEach(() => {
  vi.resetAllMocks();
  captureScreenshot.mockResolvedValue(result);
  upload.mockResolvedValue({ operationId, error: null });
});

describe("exact screenshot retention", () => {
  it("retains the exact non-passing browser reason before rejecting a required capture", async () => {
    const { rpc, input } = fixtures();
    captureScreenshot.mockResolvedValue({
      status: "unavailable",
      reason: "isolated_target_unavailable",
    });
    await expect(
      recordBrowserVerification({
        ...input,
        timings: vi.fn().mockResolvedValue(undefined),
        required: new Set(["browser:screenshot:inbox"]),
      }),
    ).rejects.toMatchObject({ code: "validation_unavailable" });
    expect(upload).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenLastCalledWith(
      "record_session_browser_verification",
      expect.objectContaining({
        p_records: [
          expect.objectContaining({
            kind: "screenshot",
            status: "unavailable",
            reason: "isolated_target_unavailable",
          }),
          expect.objectContaining({ kind: "video", status: "unavailable" }),
        ],
      }),
    );
  });
  it("preflights current scope, uploads canonical bytes, then settles the matching reservation", async () => {
    const { rpc, input } = fixtures();
    await recordBrowserVerification(input);
    expect(rpc).toHaveBeenNthCalledWith(1, "authorize_session_browser_screenshot", {
      p_run_id: runId,
      p_attempt_count: 3,
      p_commit_sha: identity.commitSha,
      p_validation_tree_sha: identity.treeSha,
      p_approval_scope_id: scope,
    });
    expect(captureScreenshot).toHaveBeenCalledWith({
      identity,
      check: plan[0],
      signal: undefined,
    });
    const stored = upload.mock.calls[0][1];
    expect(stored).toMatchObject({
      deferTransfer: true,
      bucket: "session-validation-evidence",
      workspaceId,
      contentType: "image/png",
      bytes: screenshot,
    });
    const assetId = stored.path
      .split("/")
      .at(-1)
      .replace(/\.png$/, "");
    expect(stored.path).toBe(`${workspaceId}/${runId}/browser/${assetId}.png`);
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      "record_session_browser_media_verification",
      expect.objectContaining({
        p_screenshot_approval_scope_id: scope,
        p_transfers: [{ assetId, operationId }],
        p_records: expect.arrayContaining([
          expect.objectContaining({ kind: "video", status: "unavailable" }),
          expect.objectContaining({
            kind: "screenshot",
            status: "captured",
            browserSessionId,
            manifest: {
              assetId,
              contentType: "image/png",
              sizeBytes: screenshot.length,
              sha256: createHash("sha256").update(screenshot).digest("hex"),
            },
          }),
        ]),
      }),
    );
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(
      captureScreenshot.mock.invocationCallOrder[0],
    );
    expect(upload.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[1]);
  });

  it.each([
    [{ ...result, path: "/wrong-fixture" }, false],
    [{ ...result, identity: { ...identity, attemptCount: 4 } }, false],
    [{ ...result, identity: { ...identity, treeSha: "c".repeat(40) } }, false],
    [{ ...result, bytes: Buffer.from("untrusted agent output") }, false],
    [result, true],
  ])(
    "records nonpassing evidence for invalid capture, wrong target, or upload failure",
    async (capture, failUpload) => {
      captureScreenshot.mockResolvedValue(capture);
      if (failUpload) upload.mockResolvedValue({ operationId, error: new Error("unavailable") });
      const { rpc, input } = fixtures();
      await recordBrowserVerification(input);
      expect(upload).toHaveBeenCalledTimes(failUpload ? 1 : 0);
      expect(rpc).toHaveBeenNthCalledWith(
        2,
        "record_session_browser_verification",
        expect.objectContaining({
          p_records: expect.arrayContaining([
            expect.objectContaining({
              kind: "screenshot",
              status: "failed",
              reason: "capture_failed",
            }),
          ]),
        }),
      );
    },
  );

  it.each([{ current: false }, { scope: "unrelated" }, { sourceMatches: false }])(
    "keeps the runtime and upload closed when authorization or final source no longer matches",
    async (overrides) => {
      const { rpc, input } = fixtures(overrides);
      await recordBrowserVerification(input);
      expect(captureScreenshot).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenLastCalledWith(
        "record_session_browser_verification",
        expect.objectContaining({
          p_records: expect.arrayContaining([
            expect.objectContaining(
              overrides.sourceMatches === false
                ? { kind: "screenshot", status: "failed", reason: "source_changed" }
                : { kind: "screenshot", status: "unavailable", reason: "tool_not_approved" },
            ),
          ]),
        }),
      );
    },
  );

  it("does not blame the tool approval when the approval could not be checked", async () => {
    const { rpc, input } = fixtures({ authorizationFails: true });
    await recordBrowserVerification(input);
    expect(captureScreenshot).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenLastCalledWith(
      "record_session_browser_verification",
      expect.objectContaining({
        p_records: expect.arrayContaining([
          expect.objectContaining({
            kind: "screenshot",
            status: "unavailable",
            reason: "runtime_unavailable",
          }),
        ]),
      }),
    );
  });

  it("leaves an unsettled upload to recovery when ownership cannot be confirmed", async () => {
    const { rpc, input } = fixtures({ settlementFails: true });
    await recordBrowserVerification(input);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      "authorize_session_browser_screenshot",
      "record_session_browser_media_verification",
      "record_session_browser_verification",
    ]);
    expect(rpc).toHaveBeenLastCalledWith(
      "record_session_browser_verification",
      expect.objectContaining({
        p_records: expect.arrayContaining([
          expect.objectContaining({
            kind: "screenshot",
            status: "failed",
            reason: "capture_failed",
          }),
        ]),
      }),
    );
  });
});

const videoResult = {
  ...result,
  bytes: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  startedAt: "2026-11-19T17:00:00.000Z",
  completedAt: "2026-11-19T17:00:00.375Z",
  timeline: { durationMs: 500, widthPx: 240, heightPx: 160, frameOffsetsMs: [0] },
};

describe("exact video retention", () => {
  it("persists exact mixed outcomes before rejecting a failed required video check", async () => {
    const { rpc, input } = fixtures();
    await expect(
      recordBrowserVerification({
        ...input,
        approvedToolIds: [scope, videoScope],
        videoRuntime: {
          approvalScopeId: videoScope,
          captureVideo: vi.fn().mockResolvedValue({
            status: "failed",
            reason: "capture_failed",
          }),
        },
        timings: vi.fn().mockResolvedValue(undefined),
        required: new Set(["browser:video:inbox"]),
      }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    expect(upload).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenLastCalledWith(
      "record_session_browser_media_verification",
      expect.objectContaining({
        p_run_id: runId,
        p_attempt_count: identity.attemptCount,
        p_commit_sha: identity.commitSha,
        p_validation_tree_sha: identity.treeSha,
        p_transfers: [expect.objectContaining({ operationId })],
        p_records: [
          expect.objectContaining({ kind: "screenshot", status: "captured" }),
          expect.objectContaining({ kind: "video", status: "failed", reason: "capture_failed" }),
        ],
      }),
    );
  });

  it("settles two independently approved media reservations in one receipt", async () => {
    const { rpc, input } = fixtures();
    const videoOperationId = "10000000-0000-4000-8000-000000000006";
    upload.mockResolvedValueOnce({ operationId, error: null });
    upload.mockResolvedValueOnce({ operationId: videoOperationId, error: null });
    await recordBrowserVerification({
      ...input,
      approvedToolIds: [scope, videoScope],
      videoRuntime: {
        approvalScopeId: videoScope,
        captureVideo: vi.fn().mockResolvedValue(videoResult),
      },
    });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      "authorize_session_browser_screenshot",
      "authorize_session_browser_video",
      "record_session_browser_media_verification",
    ]);
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      "authorize_session_browser_video",
      expect.objectContaining({
        p_approval_scope_id: videoScope,
        p_run_id: runId,
        p_attempt_count: identity.attemptCount,
      }),
    );
    const [imageUpload, videoUpload] = upload.mock.calls.map(([, args]) => args);
    const imageAsset = imageUpload.path
      .split("/")
      .at(-1)
      .replace(/\.png$/, "");
    const videoAsset = videoUpload.path
      .split("/")
      .at(-1)
      .replace(/\.webm$/, "");
    expect(videoUpload).toMatchObject({
      workspaceId,
      path: `${workspaceId}/${runId}/browser/${videoAsset}.webm`,
      contentType: "video/webm",
      bytes: videoResult.bytes,
      deferTransfer: true,
    });
    expect(rpc).toHaveBeenLastCalledWith(
      "record_session_browser_media_verification",
      expect.objectContaining({
        p_screenshot_approval_scope_id: scope,
        p_video_approval_scope_id: videoScope,
        p_transfers: [
          { assetId: imageAsset, operationId },
          { assetId: videoAsset, operationId: videoOperationId },
        ],
        p_records: expect.arrayContaining([
          expect.objectContaining({
            kind: "video",
            status: "captured",
            startedAt: videoResult.startedAt,
            completedAt: videoResult.completedAt,
            manifest: {
              assetId: videoAsset,
              contentType: "video/webm",
              sizeBytes: videoResult.bytes.length,
              sha256: createHash("sha256").update(videoResult.bytes).digest("hex"),
              ...videoResult.timeline,
            },
          }),
        ]),
      }),
    );
  });

  it.each([
    { ...videoResult, identity: { ...identity, attemptCount: 4 } },
    { ...videoResult, bytes: Buffer.from("truncated") },
    { ...videoResult, timeline: { ...videoResult.timeline, frameOffsetsMs: [] } },
  ])("retains no video when the workflow result cannot be verified", async (capture) => {
    const { rpc, input } = fixtures();
    await recordBrowserVerification({
      ...input,
      runtime: undefined,
      approvedToolIds: [videoScope],
      videoRuntime: {
        approvalScopeId: videoScope,
        captureVideo: vi.fn().mockResolvedValue(capture),
      },
    });
    expect(upload).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenLastCalledWith(
      "record_session_browser_verification",
      expect.objectContaining({
        p_records: expect.arrayContaining([
          expect.objectContaining({
            kind: "video",
            status: "failed",
            reason: "capture_failed",
          }),
        ]),
      }),
    );
  });
});

describe("a worker shared by several factories", () => {
  const otherRevision = "20000000-0000-4000-8000-000000000004";

  async function captureWithApproval(approvedToolIds: string[]) {
    const { rpc, input } = fixtures();
    const captureVideo = vi.fn().mockResolvedValue(videoResult);
    await recordBrowserVerification({
      ...input,
      approvedToolIds,
      videoRuntime: { approvalScopeId: videoScope, captureVideo },
    });
    return { rpc, captureVideo };
  }

  it.each([
    ["another factory's own revision", [], otherRevision],
    ["the configured revision when both are pinned", [scope, videoScope], scope.split("/")[0]],
  ])("captures under %s", async (_case, alsoPinned, expectedRevision) => {
    const { rpc } = await captureWithApproval([
      `${otherRevision}/read`,
      `${otherRevision}/capture`,
      `${otherRevision}/record_video`,
      ...alsoPinned,
    ]);
    for (const [kind, operation] of [
      ["screenshot", "capture"],
      ["video", "record_video"],
    ]) {
      expect(rpc).toHaveBeenCalledWith(
        `authorize_session_browser_${kind}`,
        expect.objectContaining({ p_approval_scope_id: `${expectedRevision}/${operation}` }),
      );
    }
    expect(rpc).toHaveBeenLastCalledWith(
      "record_session_browser_media_verification",
      expect.objectContaining({
        p_screenshot_approval_scope_id: `${expectedRevision}/capture`,
        p_video_approval_scope_id: `${expectedRevision}/record_video`,
        p_records: [
          expect.objectContaining({ kind: "screenshot", status: "captured" }),
          expect.objectContaining({ kind: "video", status: "captured" }),
        ],
      }),
    );
  });

  it("refuses a run whose factory approved no operation with the exact capture name", async () => {
    const { rpc, captureVideo } = await captureWithApproval([
      `${otherRevision}/read`,
      `${otherRevision}/pre_capture`,
      `${otherRevision}/capture.all`,
      `${otherRevision}/Record_Video`,
    ]);
    expect(captureScreenshot).not.toHaveBeenCalled();
    expect(captureVideo).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(rpc.mock.calls).toEqual([
      [
        "record_session_browser_verification",
        expect.objectContaining({
          p_records: [
            expect.objectContaining({ kind: "screenshot", reason: "tool_not_approved" }),
            expect.objectContaining({ kind: "video", reason: "tool_not_approved" }),
          ],
        }),
      ],
    ]);
  });
});
