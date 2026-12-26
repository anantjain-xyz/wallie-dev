import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  capture: vi.fn(),
  checkpoint: vi.fn(),
  pinPlan: vi.fn(),
  readIdentity: vi.fn(),
}));
vi.mock("@/lib/workspaces/resource-operations", () => ({ uploadWorkspaceObject: mocks.upload }));
vi.mock("./capture", () => ({
  captureValidationEvidence: mocks.capture,
  readValidationIdentity: mocks.readIdentity,
}));
vi.mock("./plan", () => ({ pinValidationPlan: mocks.pinPlan }));
vi.mock("@/lib/pipeline/source-checkpoint", () => ({ captureSourceCheckpoint: mocks.checkpoint }));
import { AttemptHandoffError, ValidationDiagnosticError } from "@/lib/pipeline/attempt-handoff";
import {
  persistValidationEvidence,
  admitValidationPlan,
  shouldCaptureValidationEvidence,
  validateCheckpoint,
} from "./service";

const sha = "a".repeat(40);
const tree = "b".repeat(40);
const record = () => ({
  key: "unit",
  command: "pnpm test",
  provenance: "harness" as const,
  status: "passed" as const,
  exitCode: 0,
  startedAt: "2026-11-06T01:00:00Z",
  completedAt: "2026-11-06T01:01:00Z",
  commitSha: sha,
  treeSha: tree,
  finalCommitSha: sha,
  finalTreeSha: tree,
  reportKeys: ["unit/report"],
  missingRequiredReports: [],
});
const evidence = () => ({
  commitSha: sha,
  treeSha: tree,
  records: [record()],
  visualProofs: [],
  assets: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      key: "unit/report",
      kind: "report" as const,
      required: true,
      bytes: Buffer.from("[redacted] test passed"),
      contentType: "text/plain" as const,
    },
  ],
});
function adminMock() {
  const rpc = vi.fn().mockReturnValue(Promise.resolve({ data: {}, error: null }));
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    single: vi.fn(),
  };
  return { rpc, from: vi.fn(() => query), query };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.upload.mockResolvedValue({ error: null });
  mocks.capture.mockResolvedValue(evidence());
  mocks.pinPlan.mockResolvedValue({ plan: { version: 1, commands: [] } });
  mocks.readIdentity.mockResolvedValue({ clean: true, commitSha: sha, treeSha: tree });
  mocks.checkpoint.mockResolvedValue({ kind: "unchanged", baseSha: sha, headSha: sha });
});
describe("validation plan admission", () => {
  it("admits an empty plan only when no required check is missing", () => {
    const input = {
      plan: { version: 1 as const, commands: [] },
      mediaAvailable: () => false,
    };
    expect(admitValidationPlan({ ...input, profile: { requiredEvidence: [] } })).toEqual(new Set());
    expect(() =>
      admitValidationPlan({ ...input, profile: { requiredEvidence: ["unit"] } }),
    ).toThrow(expect.objectContaining({ code: "validation_incomplete" }));
  });

  it("does not reject a plan for the sum of its declared timeouts", () => {
    const commands = [300, 300, 300, 120].map((timeoutSeconds, index) => ({
      key: `check-${index}`,
      command: "pnpm check",
      timeoutSeconds,
      reports: [],
    }));
    expect(
      admitValidationPlan({
        plan: { version: 1, commands },
        profile: { requiredEvidence: ["check-0"] },
        mediaAvailable: () => false,
      }),
    ).toEqual(new Set(["check-0"]));
  });

  it.each([true, false])(
    "does not treat an unavailable required browser check as optional (%s)",
    (planRequires) => {
      const browser = [
        {
          key: "fixture",
          path: "/fixture",
          timeoutSeconds: 30,
          interactions: [],
          regionTestId: "view",
          excludedTestIds: [],
          evidence: [{ kind: "screenshot" as const, required: planRequires }],
        },
      ];
      const input = {
        plan: { version: 2 as const, commands: [], browser },
        mediaAvailable: () => false,
      };
      expect(() =>
        admitValidationPlan({
          ...input,
          profile: { requiredEvidence: planRequires ? [] : ["browser:screenshot:fixture"] },
        }),
      ).toThrow(expect.objectContaining({ code: "validation_unavailable" }));
      expect(
        admitValidationPlan({
          ...input,
          profile: { requiredEvidence: [] },
          plan: {
            ...input.plan,
            browser: [{ ...browser[0]!, evidence: [{ kind: "screenshot", required: false }] }],
          },
        }),
      ).toEqual(new Set());
    },
  );
});
describe("durable validation evidence", () => {
  it("executes the plan saved for this run and exact checkpoint", async () => {
    const plan = {
      version: 1,
      commands: [{ key: "unit", command: "pnpm test", timeoutSeconds: 300, reports: [] }],
    };
    mocks.pinPlan.mockResolvedValue({ plan });
    const admin = adminMock();
    await validateCheckpoint({
      admin: admin as never,
      workspaceId: "ws",
      pipelineId: "pipeline",
      runId: "run",
      sandbox: {} as never,
      checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
      secrets: [],
    });
    expect(mocks.pinPlan).toHaveBeenCalledWith(
      expect.objectContaining({ runId: "run", commitSha: sha }),
    );
    expect(mocks.capture).toHaveBeenCalledWith(expect.objectContaining({ plan, commitSha: sha }));
  });
  it.each([
    { approvedToolIds: undefined, reason: "runtime_unavailable" },
    { approvedToolIds: ["an-ordinary-tool-revision/read"], reason: "runtime_unavailable" },
    { approvedToolIds: [], reason: "tool_not_approved" },
  ])(
    "records $reason on the frozen identity while executing commands",
    async ({ approvedToolIds, reason }) => {
      const plan = {
        version: 2,
        commands: [{ key: "unit", command: "pnpm test", timeoutSeconds: 30, reports: [] }],
        browser: [
          {
            key: "inbox",
            path: "/inbox",
            timeoutSeconds: 10,
            interactions: [],
            regionTestId: "inbox-preview",
            excludedTestIds: [],
            evidence: [{ kind: "screenshot", required: true }],
          },
        ],
      };
      const runId = "11111111-1111-4111-8111-111111111111";
      mocks.pinPlan.mockResolvedValue({
        plan,
        browserIdentity: { runId, attemptCount: 3, commitSha: sha, treeSha: tree },
      });
      const admin = adminMock();
      admin.rpc.mockImplementation(async (name: string) => {
        if (name === "record_session_browser_verification") {
          throw new Error("browser receipt transport closed");
        }
        return { data: {}, error: null };
      });
      await validateCheckpoint({
        admin: admin as never,
        workspaceId: "ws",
        pipelineId: "pipeline",
        approvedToolIds,
        runId,
        sandbox: {} as never,
        checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
        secrets: [],
      });
      expect(admin.rpc).toHaveBeenCalledWith("record_session_browser_verification", {
        p_run_id: runId,
        p_attempt_count: 3,
        p_commit_sha: sha,
        p_validation_tree_sha: tree,
        p_records: [
          {
            key: "inbox",
            kind: "screenshot",
            path: "/inbox",
            policy: "isolated-fixture-v1",
            status: "unavailable",
            reason,
          },
        ],
      });
      expect(mocks.capture).toHaveBeenCalledWith(expect.objectContaining({ plan, commitSha: sha }));
      expect(admin.rpc).toHaveBeenCalledWith(
        "record_session_validation_evidence_with_visual_proofs",
        expect.objectContaining({ p_run_id: runId }),
      );
    },
  );

  it("checks final checkout identity after text evidence before allowing browser capture", async () => {
    const runId = "11111111-1111-4111-8111-111111111111";
    const approvedToolScope = "11111111-1111-4111-8111-222222222222/capture";
    const captureScreenshot = vi.fn();
    mocks.pinPlan.mockResolvedValue({
      plan: {
        version: 2,
        commands: [],
        browser: [
          {
            key: "ready",
            path: "/fixture",
            timeoutSeconds: 10,
            interactions: [],
            regionTestId: "public",
            excludedTestIds: [],
            evidence: [{ kind: "screenshot", required: true }],
          },
        ],
      },
      browserIdentity: { runId, attemptCount: 1, commitSha: sha, treeSha: tree },
    });
    mocks.readIdentity.mockResolvedValue({ clean: true, commitSha: sha, treeSha: "c".repeat(40) });
    const admin = adminMock();
    await validateCheckpoint({
      admin: admin as never,
      workspaceId: "ws",
      pipelineId: "pipeline",
      approvedToolIds: [approvedToolScope],
      browserRuntime: { approvalScopeId: approvedToolScope, captureScreenshot },
      runId,
      sandbox: {} as never,
      checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
      secrets: [],
    });
    expect(captureScreenshot).not.toHaveBeenCalled();
    expect(admin.rpc.mock.calls.map(([name]) => name)).toEqual([
      "record_session_validation_evidence_with_visual_proofs",
      "record_session_browser_verification",
    ]);
    expect(admin.rpc).toHaveBeenLastCalledWith(
      "record_session_browser_verification",
      expect.objectContaining({
        p_records: [expect.objectContaining({ status: "failed", reason: "source_changed" })],
      }),
    );
  });

  it("preserves source without running commands if the plan cannot be frozen", async () => {
    mocks.pinPlan.mockRejectedValue(new Error("plan conflict"));
    const admin = adminMock();
    const checkpoint = { kind: "unchanged" as const, baseSha: sha, headSha: sha };
    expect(
      await validateCheckpoint({
        admin: admin as never,
        workspaceId: "ws",
        pipelineId: "pipeline",
        runId: "run",
        sandbox: {} as never,
        checkpoint,
        secrets: [],
      }),
    ).toEqual(checkpoint);
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(admin.rpc).not.toHaveBeenCalled();
  });
  const visualProof = (required = true) => ({
    id: "77777777-7777-4777-8777-777777777777",
    commandKey: "unit",
    key: "unit/desktop",
    label: "desktop",
    required,
    bytes: Buffer.from("png bytes"),
    width: 1280,
    height: 900,
  });

  it("uploads sanitized visual proofs and records them with the receipts in one call", async () => {
    const admin = adminMock();
    const proof = visualProof();
    expect(
      await persistValidationEvidence({
        admin: admin as never,
        workspaceId: "ws",
        runId: "run",
        evidence: { ...evidence(), visualProofs: [proof] },
      }),
    ).toBe(true);
    expect(mocks.upload).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        bucket: "session-validation-evidence",
        path: `ws/run/visual-proofs/${proof.id}.png`,
        bytes: proof.bytes,
        contentType: "image/png",
      }),
    );
    expect(admin.rpc.mock.calls.map(([name]) => name)).toEqual([
      "record_session_validation_evidence_with_visual_proofs",
    ]);
    const call = admin.rpc.mock.calls[0]![1] as {
      p_records: Array<Record<string, unknown>>;
      p_visual_proofs: Array<Record<string, unknown>>;
    };
    expect(call).toMatchObject({
      p_run_id: "run",
      p_commit_sha: sha,
      p_validation_tree_sha: tree,
      p_records: [expect.objectContaining({ status: "passed", missingRequiredReports: [] })],
      p_visual_proofs: [
        expect.objectContaining({
          id: proof.id,
          evidenceKey: proof.key,
          required: true,
          storagePath: `ws/run/visual-proofs/${proof.id}.png`,
          widthPx: 1280,
          heightPx: 900,
          contentType: "image/png",
        }),
      ],
    });
    // Exactly the ten keys internal.record_session_visual_proofs accepts.
    expect(Object.keys(call.p_visual_proofs[0]!).sort()).toEqual(
      [
        "contentType",
        "evidenceKey",
        "heightPx",
        "id",
        "label",
        "required",
        "sha256",
        "sizeBytes",
        "storagePath",
        "widthPx",
      ].sort(),
    );
  });

  it.each([
    ["the upload fails", undefined],
    ["the required upload is skipped at the finalization deadline", Date.now() - 1],
  ])(
    "fails the producing receipt when a required visual proof is not retained (%s)",
    async (_case, deadline) => {
      mocks.upload.mockImplementation(async (_admin, input: { path: string }) =>
        input.path.includes("/visual-proofs/")
          ? { error: new Error("unavailable") }
          : { error: null },
      );
      const admin = adminMock();
      const other = { ...record(), key: "lint", reportKeys: [] };
      expect(
        await persistValidationEvidence({
          admin: admin as never,
          workspaceId: "ws",
          runId: "run",
          evidence: { ...evidence(), records: [record(), other], visualProofs: [visualProof()] },
          ...(deadline === undefined ? {} : { finalizationDeadlineMs: deadline }),
        }),
      ).toBe(false);
      expect(admin.rpc.mock.calls[0]![1]).toMatchObject({
        p_visual_proofs: [],
        p_records: [
          expect.objectContaining({
            key: "unit",
            status: "failed",
            missingRequiredReports: ["unit/desktop"],
          }),
          expect.objectContaining({ key: "lint", status: "passed", missingRequiredReports: [] }),
        ],
      });
    },
  );

  it("keeps a receipt passing when only an optional visual proof is lost", async () => {
    mocks.upload.mockImplementation(async (_admin, input: { path: string }) =>
      input.path.includes("/visual-proofs/")
        ? { error: new Error("unavailable") }
        : { error: null },
    );
    const admin = adminMock();
    expect(
      await persistValidationEvidence({
        admin: admin as never,
        workspaceId: "ws",
        runId: "run",
        evidence: { ...evidence(), visualProofs: [visualProof(false)] },
      }),
    ).toBe(true);
    expect(admin.rpc.mock.calls[0]![1]).toMatchObject({
      p_visual_proofs: [],
      p_records: [expect.objectContaining({ status: "passed", missingRequiredReports: [] })],
    });
  });

  it("uploads redacted bytes with immutable workspace identity and hashes the persisted bytes", async () => {
    const admin = adminMock();
    await persistValidationEvidence({
      admin: admin as never,
      workspaceId: "ws",
      runId: "run",
      evidence: evidence(),
    });
    expect(mocks.upload).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        bucket: "session-validation-evidence",
        path: "ws/run/33333333-3333-4333-8333-333333333333",
        bytes: Buffer.from("[redacted] test passed"),
      }),
    );
    expect(admin.rpc).toHaveBeenCalledWith(
      "record_session_validation_evidence_with_visual_proofs",
      expect.objectContaining({
        p_commit_sha: sha,
        p_validation_tree_sha: tree,
        p_assets: [
          expect.objectContaining({
            key: "unit/report",
            sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            sizeBytes: 22,
          }),
        ],
      }),
    );
  });
  it("does not mark a command passed when a required upload is inaccessible", async () => {
    mocks.upload.mockRejectedValue(new Error("provider secret detail"));
    const admin = adminMock();
    await persistValidationEvidence({
      admin: admin as never,
      workspaceId: "ws",
      runId: "run",
      evidence: evidence(),
    });
    expect(admin.rpc.mock.calls[0][1]).toMatchObject({
      p_assets: [],
      p_records: [
        expect.objectContaining({ status: "failed", missingRequiredReports: ["unit/report"] }),
      ],
    });
  });
  it("keeps optional asset failure distinct from a required report", async () => {
    mocks.upload.mockResolvedValue({ error: new Error("unavailable") });
    const admin = adminMock();
    const capture = evidence();
    capture.assets[0].required = false;
    await persistValidationEvidence({
      admin: admin as never,
      workspaceId: "ws",
      runId: "run",
      evidence: capture,
    });
    expect(admin.rpc.mock.calls[0][1]).toMatchObject({
      p_assets: [],
      p_records: [expect.objectContaining({ status: "passed", missingRequiredReports: [] })],
    });
  });
  it.each([false, true])(
    "protects required evidence from a stalled optional log (parent aborted: %s)",
    async (parentAborted) => {
      vi.useFakeTimers();
      try {
        const admin = adminMock();
        const parent = new AbortController();
        const capture: Parameters<typeof persistValidationEvidence>[0]["evidence"] = evidence();
        const logId = "44444444-4444-4444-8444-444444444444";
        capture.assets.unshift({
          ...capture.assets[0],
          id: logId,
          key: "unit/log",
          kind: "log",
          required: false,
        });
        const optionalStarted = Promise.withResolvers<AbortSignal>();
        mocks.upload
          .mockResolvedValueOnce({ error: null })
          .mockImplementationOnce((_, input: { signal: AbortSignal }) => {
            optionalStarted.resolve(input.signal);
            return new Promise(() => undefined);
          });
        const operation = persistValidationEvidence({
          admin: admin as never,
          workspaceId: "ws",
          runId: "run",
          evidence: capture,
          finalizationDeadlineMs: Date.now() + 60_000,
          signal: parentAborted ? parent.signal : undefined,
        });
        const reason = new Error("Attempt was canceled");
        const outcome = parentAborted ? expect(operation).rejects.toBe(reason) : operation;
        const optional = await optionalStarted.promise;
        expect(mocks.upload.mock.calls.map(([, asset]) => asset.path)).toEqual([
          `ws/run/${capture.assets[1].id}`,
          `ws/run/${logId}`,
        ]);
        if (parentAborted) parent.abort(reason);
        else await vi.advanceTimersByTimeAsync(5_000);
        await outcome;
        expect(optional.aborted).toBe(true);
        if (parentAborted) expect(admin.rpc).not.toHaveBeenCalled();
        else
          expect(admin.rpc).toHaveBeenCalledWith(
            "record_session_validation_evidence_with_visual_proofs",
            expect.objectContaining({
              p_assets: [expect.objectContaining({ key: "unit/report" })],
              p_records: [expect.objectContaining({ status: "passed" })],
            }),
          );
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it.each(["assets", "visualProofs"] as const)(
    "uploads at most four %s at once and records them in capture order without the failed one",
    async (kind) => {
      const admin = adminMock();
      const base = evidence();
      const ids = Array.from({ length: 6 }, (_, index) => `file-${index}`);
      const capture: Parameters<typeof persistValidationEvidence>[0]["evidence"] = {
        ...base,
        assets:
          kind === "assets"
            ? ids.map((id) => ({ ...base.assets[0], id, key: `unit/${id}`, required: false }))
            : [],
        visualProofs:
          kind === "visualProofs"
            ? ids.map((id) => ({
                bytes: Buffer.from(id),
                commandKey: "unit",
                height: 1,
                id,
                key: `unit/${id}`,
                label: id,
                required: false,
                width: 1,
              }))
            : [],
      };
      const pending: Array<(result: { error: Error | null }) => void> = [];
      mocks.upload.mockImplementation(
        () => new Promise((resolve) => pending.push((result) => resolve(result))),
      );
      const operation = persistValidationEvidence({
        admin: admin as never,
        workspaceId: "ws",
        runId: "run",
        evidence: capture,
      });
      await vi.waitFor(() => expect(pending).toHaveLength(4));
      await new Promise((resolve) => setImmediate(resolve));
      expect(pending).toHaveLength(4);
      // The last started finishes first, and the second one fails.
      pending[3]({ error: null });
      await vi.waitFor(() => expect(pending).toHaveLength(5));
      pending[1]({ error: new Error("refused") });
      await vi.waitFor(() => expect(pending).toHaveLength(6));
      for (const index of [5, 4, 2, 0]) pending[index]({ error: null });
      await operation;
      const recorded = admin.rpc.mock.calls[0][1][
        kind === "assets" ? "p_assets" : "p_visual_proofs"
      ] as Array<{ id: string }>;
      expect(recorded.map(({ id }) => id)).toEqual(ids.filter((id) => id !== "file-1"));
    },
  );
  it("starts no further upload and records nothing once the attempt is aborted", async () => {
    const admin = adminMock();
    const base = evidence();
    const parent = new AbortController();
    mocks.upload.mockImplementation(() => new Promise(() => undefined));
    const operation = persistValidationEvidence({
      admin: admin as never,
      workspaceId: "ws",
      runId: "run",
      evidence: {
        ...base,
        assets: Array.from({ length: 6 }, (_, index) => ({ ...base.assets[0], id: `${index}` })),
      },
      signal: parent.signal,
    });
    const reason = new Error("Attempt was canceled");
    const outcome = expect(operation).rejects.toBe(reason);
    await vi.waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(4));
    parent.abort(reason);
    await outcome;
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.upload).toHaveBeenCalledTimes(4);
    expect(admin.rpc).not.toHaveBeenCalled();
  });
  it("uses static diagnostics on a failed record write", async () => {
    const admin = adminMock();
    admin.rpc.mockReturnValue(Promise.resolve({ data: null, error: new Error("secret") }));
    await expect(
      persistValidationEvidence({
        admin: admin as never,
        workspaceId: "ws",
        runId: "run",
        evidence: evidence(),
      }),
    ).rejects.toThrow(/^Validation evidence could not be recorded\.$/);
  });
  it("never executes validation for an analysis-only policy", async () => {
    const admin = adminMock();
    admin.query.maybeSingle.mockResolvedValue({
      data: { current_revision_id: "revision" },
      error: null,
    } as never);
    admin.query.single.mockResolvedValue({
      data: {
        requirements: {
          version: 1,
          deliveryMode: "analysis",
          requiredChecks: [],
          requiredEvidence: [],
          minimumApprovals: 0,
          requireCodeOwnerReview: false,
          requireResolvedThreads: false,
          freshnessSeconds: 60,
          requireArtifactApprovalForDelivery: false,
        },
      },
      error: null,
    });
    const checkpoint = { kind: "unchanged" as const, baseSha: sha, headSha: sha };
    expect(
      await validateCheckpoint({
        admin: admin as never,
        workspaceId: "ws",
        pipelineId: "pipeline",
        runId: "run",
        sandbox: {} as never,
        checkpoint,
        secrets: [],
      }),
    ).toBe(checkpoint);
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(admin.rpc).not.toHaveBeenCalled();
  });
  it("does not invent execution if the policy cannot be loaded", async () => {
    const admin = adminMock();
    admin.query.maybeSingle.mockResolvedValue({ data: null, error: new Error("detail") });
    await expect(shouldCaptureValidationEvidence(admin as never, "ws", "pipeline")).rejects.toThrow(
      "Validation policy is unavailable.",
    );
    expect(mocks.capture).not.toHaveBeenCalled();
  });
  it("does not read the live delivery policy for a pinned revision or explicit absence", async () => {
    const admin = adminMock();
    admin.query.single.mockResolvedValue({
      data: {
        requirements: {
          version: 1,
          deliveryMode: "analysis",
          requiredChecks: [],
          requiredEvidence: [],
          minimumApprovals: 0,
          requireCodeOwnerReview: false,
          requireResolvedThreads: false,
          freshnessSeconds: 60,
          requireArtifactApprovalForDelivery: false,
        },
      },
      error: null,
    });
    expect(await shouldCaptureValidationEvidence(admin as never, "ws", "pipeline", null)).toBe(
      true,
    );
    expect(await shouldCaptureValidationEvidence(admin as never, "ws", "pipeline", "pinned")).toBe(
      false,
    );
    expect(admin.from).toHaveBeenCalledExactlyOnceWith("delivery_policy_revisions");
    expect(admin.query.eq).toHaveBeenCalledWith("id", "pinned");
  });
  it("preserves source even if evidence persistence fails", async () => {
    const admin = adminMock();
    admin.rpc.mockReturnValue(Promise.resolve({ error: new Error("unavailable") }));
    const input = {
      admin: admin as never,
      workspaceId: "ws",
      pipelineId: "pipeline",
      runId: "run",
      sandbox: {} as never,
      checkpoint: { kind: "unchanged" as const, baseSha: sha, headSha: sha },
      secrets: [],
    };
    expect(await validateCheckpoint(input)).toEqual(input.checkpoint);
    expect(mocks.checkpoint).toHaveBeenCalled();
  });
  it("retains a later edit and marks all prior passed receipts stale", async () => {
    const admin = adminMock();
    const finalSha = "c".repeat(40);
    mocks.checkpoint.mockResolvedValue({ kind: "unchanged", baseSha: sha, headSha: finalSha });
    const sandbox = {
      exec: vi.fn().mockResolvedValue({
        output: async () => ({ stdout: "d".repeat(40), stderr: "" }),
        exitCode: Promise.resolve(0),
      }),
    };
    await validateCheckpoint({
      admin: admin as never,
      workspaceId: "ws",
      pipelineId: "pipeline",
      runId: "run",
      sandbox: sandbox as never,
      checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
      secrets: [],
    });
    expect(admin.rpc.mock.calls[0][1]).toMatchObject({
      p_commit_sha: finalSha,
      p_records: [expect.objectContaining({ commitSha: sha, status: "stale" })],
    });
  });
  it.each(["exec", "output"])(
    "preserves captured source when the optional tree probe fails at %s",
    async (failure) => {
      const admin = adminMock();
      const finalCheckpoint = { kind: "unchanged" as const, baseSha: sha, headSha: "c".repeat(40) };
      mocks.checkpoint.mockResolvedValue(finalCheckpoint);
      const exec = vi.fn().mockImplementation(async () => {
        if (failure === "exec") throw new Error("private transport detail");
        return {
          output: async () => {
            throw new Error("private output detail");
          },
          exitCode: Promise.resolve(0),
        };
      });
      expect(
        await validateCheckpoint({
          admin: admin as never,
          workspaceId: "ws",
          pipelineId: "pipeline",
          runId: "run",
          sandbox: { exec } as never,
          checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
          secrets: [],
        }),
      ).toBe(finalCheckpoint);
      expect(admin.rpc).not.toHaveBeenCalled();
      expect(mocks.upload).not.toHaveBeenCalled();
    },
  );

  it("propagates cancellation during the optional tree probe", async () => {
    const admin = adminMock();
    const controller = new AbortController();
    mocks.checkpoint.mockResolvedValue({
      kind: "unchanged",
      baseSha: sha,
      headSha: "c".repeat(40),
    });
    const exec = vi.fn(async () => {
      controller.abort();
      throw new Error("transport failed after abort");
    });
    await expect(
      validateCheckpoint({
        admin: admin as never,
        workspaceId: "ws",
        pipelineId: "pipeline",
        runId: "run",
        sandbox: { exec } as never,
        checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
        secrets: [],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("surfaces secret-free plan diagnostics and logs a warning during handoff validation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      mocks.pinPlan.mockRejectedValueOnce(
        new ValidationDiagnosticError("Validation plan is invalid.", {
          stage: "plan",
          failure: "invalid_schema",
          path: "commands.1.timeoutSeconds",
          issue: "too_big",
        }),
      );
      const admin = adminMock();
      const handoff = {
        profile: { requiredEvidence: [] },
        requireEvidenceOnUnchanged: false,
        deadlineMs: Date.now() + 60_000,
        finalizationDeadlineMs: Date.now() + 120_000,
        signal: new AbortController().signal,
        timings: vi.fn().mockResolvedValue(undefined),
        beginFinalization: vi.fn().mockResolvedValue(undefined),
      };
      await expect(
        validateCheckpoint({
          admin: admin as never,
          workspaceId: "ws",
          pipelineId: "pipeline",
          runId: "run-diag",
          sandbox: {} as never,
          checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
          secrets: [],
          handoff,
        }),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof AttemptHandoffError &&
          error.code === "validation_incomplete" &&
          error.message ===
            "Wallie could not complete validation on the exact checkpoint. Diagnostic: stage=plan failure=invalid_schema path=commands.1.timeoutSeconds issue=too_big.",
      );
      expect(warn).toHaveBeenCalledWith("Validation handoff incomplete.", {
        runId: "run-diag",
        stage: "plan",
        failure: "invalid_schema",
        path: "commands.1.timeoutSeconds",
        issue: "too_big",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("never leaks raw exception messages when an unexpected error aborts handoff validation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      mocks.pinPlan.mockRejectedValueOnce(new TypeError("provider secret-token-123"));
      const admin = adminMock();
      const handoff = {
        profile: { requiredEvidence: [] },
        requireEvidenceOnUnchanged: false,
        deadlineMs: Date.now() + 60_000,
        finalizationDeadlineMs: Date.now() + 120_000,
        signal: new AbortController().signal,
        timings: vi.fn().mockResolvedValue(undefined),
        beginFinalization: vi.fn().mockResolvedValue(undefined),
      };
      await expect(
        validateCheckpoint({
          admin: admin as never,
          workspaceId: "ws",
          pipelineId: "pipeline",
          runId: "run-unexpected",
          sandbox: {} as never,
          checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
          secrets: ["secret-token-123"],
          handoff,
        }),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof AttemptHandoffError &&
          error.code === "validation_incomplete" &&
          error.message ===
            "Wallie could not complete validation on the exact checkpoint. Diagnostic: stage=plan failure=unexpected error=TypeError." &&
          !error.message.includes("secret-token-123"),
      );
      expect(warn).toHaveBeenCalledWith("Validation handoff incomplete.", {
        runId: "run-unexpected",
        stage: "plan",
        failure: "unexpected",
        errorName: "TypeError",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("preserves database error codes when evidence persistence fails during handoff", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const plan = {
        version: 1 as const,
        commands: [{ key: "unit", command: "pnpm test", timeoutSeconds: 60, reports: [] }],
      };
      mocks.pinPlan.mockResolvedValueOnce({ plan, treeSha: tree });
      const admin = adminMock();
      admin.rpc.mockResolvedValueOnce({
        data: null,
        error: { code: "23514", message: "raw postgres detail" },
      });
      const handoff = {
        profile: { requiredEvidence: [] },
        requireEvidenceOnUnchanged: false,
        deadlineMs: Date.now() + 60_000,
        finalizationDeadlineMs: Date.now() + 120_000,
        signal: new AbortController().signal,
        timings: vi.fn().mockResolvedValue(undefined),
        beginFinalization: vi.fn().mockResolvedValue(undefined),
      };
      await expect(
        validateCheckpoint({
          admin: admin as never,
          workspaceId: "ws",
          pipelineId: "pipeline",
          runId: "run-persist",
          sandbox: {} as never,
          checkpoint: { kind: "unchanged", baseSha: sha, headSha: sha },
          secrets: [],
          handoff,
        }),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof AttemptHandoffError &&
          error.code === "validation_incomplete" &&
          error.message ===
            "Wallie could not complete validation on the exact checkpoint. Diagnostic: stage=persist failure=evidence_persist_failed code=23514.",
      );
      expect(warn).toHaveBeenCalledWith("Validation handoff incomplete.", {
        runId: "run-persist",
        stage: "persist",
        failure: "evidence_persist_failed",
        errorCode: "23514",
      });
    } finally {
      warn.mockRestore();
    }
  });
});
