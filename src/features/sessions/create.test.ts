import { describe, expect, it } from "vitest";

import { createSessionPayloadSchema, normalizeCreateSessionPayload } from "./create";
import { extractLinearIssueId } from "./linear-issue-url";

const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const STAGE_ID = "33333333-3333-4333-8333-333333333333";
const ATTACHMENT_ID = "44444444-4444-4444-8444-444444444444";
const SOURCE_SESSION_ID = "deadbeef-5555-4555-8555-555555555555";

describe("createSessionPayloadSchema", () => {
  it("accepts either a prompt or a Linear issue URL", () => {
    expect(
      createSessionPayloadSchema.safeParse({ promptMd: "Build it", workspaceId: WORKSPACE_ID })
        .success,
    ).toBe(true);
    expect(
      createSessionPayloadSchema.safeParse({
        linearIssueUrl: "https://linear.app/acme/issue/TEAM-42/build-it",
        workspaceId: WORKSPACE_ID,
      }).success,
    ).toBe(true);
  });

  it("rejects a payload without either work source", () => {
    const result = createSessionPayloadSchema.safeParse({
      linearIssueUrl: "  ",
      promptMd: "  ",
      workspaceId: WORKSPACE_ID,
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Enter a Linear issue URL or a prompt.");
  });

  it("rejects URLs that do not identify an issue on Linear", () => {
    const result = createSessionPayloadSchema.safeParse({
      linearIssueUrl: "https://linear.app/acme/settings",
      promptMd: "Additional context",
      workspaceId: WORKSPACE_ID,
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Linear issue URL is invalid.");
  });

  it("requires a nonempty unique stage selection when one is provided", () => {
    expect(
      createSessionPayloadSchema.safeParse({
        promptMd: "Build it",
        selectedStageIds: [],
        workspaceId: WORKSPACE_ID,
      }).success,
    ).toBe(false);
    expect(
      createSessionPayloadSchema.safeParse({
        promptMd: "Build it",
        selectedStageIds: [STAGE_ID, STAGE_ID],
        workspaceId: WORKSPACE_ID,
      }).success,
    ).toBe(false);
    expect(
      createSessionPayloadSchema.safeParse({
        promptMd: "Build it",
        selectedStageIds: [STAGE_ID],
        workspaceId: WORKSPACE_ID,
      }).success,
    ).toBe(true);
  });

  it("accepts at most five unique attachment ids", () => {
    expect(
      createSessionPayloadSchema.safeParse({
        attachmentIds: [ATTACHMENT_ID],
        promptMd: "Build it",
        workspaceId: WORKSPACE_ID,
      }).success,
    ).toBe(true);
    expect(
      createSessionPayloadSchema.safeParse({
        attachmentIds: [ATTACHMENT_ID, ATTACHMENT_ID],
        promptMd: "Build it",
        workspaceId: WORKSPACE_ID,
      }).success,
    ).toBe(false);
    expect(
      createSessionPayloadSchema.safeParse({
        attachmentIds: Array.from(
          { length: 6 },
          (_, index) => `00000000-0000-4000-8000-00000000000${index + 1}`,
        ),
        promptMd: "Build it",
        workspaceId: WORKSPACE_ID,
      }).success,
    ).toBe(false);
  });

  it("requires a creation request id for an explicit restart", () => {
    const input = {
      promptMd: "Try another approach",
      restartOfSessionId: SOURCE_SESSION_ID.toUpperCase(),
      workspaceId: WORKSPACE_ID,
    };
    expect(createSessionPayloadSchema.safeParse(input).error?.issues[0]?.path).toEqual([
      "requestId",
    ]);
    expect(
      normalizeCreateSessionPayload(
        createSessionPayloadSchema.parse({ ...input, requestId: ATTACHMENT_ID }),
      ),
    ).toMatchObject({
      requestId: ATTACHMENT_ID,
      restartOfSessionId: SOURCE_SESSION_ID,
    });
  });

  it("normalizes a reviewed override for a confirmed new pipeline session", () => {
    const input = {
      promptMd: "Use an approved fallback.",
      workspaceId: WORKSPACE_ID,
      requestId: ATTACHMENT_ID,
      factoryDefinitionDigest: "a".repeat(64),
      routingOverride: {
        expectedActivationNumber: 4,
        ruleId: SOURCE_SESSION_ID.toUpperCase(),
        target: "rule_fallback",
        reason: "  Verify the reviewed fallback.  ",
      },
    };
    expect(normalizeCreateSessionPayload(createSessionPayloadSchema.parse(input))).toMatchObject({
      routingOverride: {
        expectedActivationNumber: 4,
        ruleId: SOURCE_SESSION_ID,
        target: "rule_fallback",
        reason: "Verify the reviewed fallback.",
      },
    });
    for (const invalid of [
      { requestId: undefined },
      { factoryDefinitionDigest: undefined },
      { draftSpecification: true },
      { restartOfSessionId: SOURCE_SESSION_ID },
      { routingOverride: { ...input.routingOverride, reason: " " } },
      { routingOverride: { ...input.routingOverride, model: "arbitrary" } },
    ]) {
      expect(createSessionPayloadSchema.safeParse({ ...input, ...invalid }).success).toBe(false);
    }
  });

  it("names the stage only for a per-stage override and keeps a session-wide one unchanged", () => {
    const routingOverride = {
      expectedActivationNumber: 4,
      ruleId: SOURCE_SESSION_ID,
      target: "primary",
      reason: "Pin the plan stage.",
    };
    const input = {
      promptMd: "Plan it.",
      workspaceId: WORKSPACE_ID,
      requestId: ATTACHMENT_ID,
      factoryDefinitionDigest: "a".repeat(64),
      routingOverride,
    };
    // A session-wide (version 1) override carries no stage key, so its fingerprint is unchanged.
    expect(
      normalizeCreateSessionPayload(createSessionPayloadSchema.parse(input)).routingOverride,
    ).toStrictEqual(routingOverride);
    expect(
      normalizeCreateSessionPayload(
        createSessionPayloadSchema.parse({
          ...input,
          routingOverride: { ...routingOverride, stageId: STAGE_ID.toUpperCase() },
        }),
      ).routingOverride,
    ).toStrictEqual({ ...routingOverride, stageId: STAGE_ID });
    expect(
      createSessionPayloadSchema.safeParse({
        ...input,
        routingOverride: { ...routingOverride, stageId: "plan" },
      }).success,
    ).toBe(false);
  });
});

describe("auto-approve plan option", () => {
  it("accepts the option only for a plain pipeline session", () => {
    expect(
      createSessionPayloadSchema.safeParse({
        autoApprovePlanStage: true,
        promptMd: "Build it",
        workspaceId: WORKSPACE_ID,
      }).success,
    ).toBe(true);
    expect(
      createSessionPayloadSchema.safeParse({
        autoApprovePlanStage: true,
        factoryDefinitionDigest: "a".repeat(64),
        promptMd: "Build it",
        requestId: SOURCE_SESSION_ID,
        workspaceId: WORKSPACE_ID,
        workflowSelection: { activationId: STAGE_ID, workflowId: ATTACHMENT_ID },
      }).success,
    ).toBe(false);
  });

  it("normalizes the option only when enabled", () => {
    const base = { promptMd: "Build it", workspaceId: WORKSPACE_ID };
    expect(
      normalizeCreateSessionPayload(createSessionPayloadSchema.parse(base)),
    ).not.toHaveProperty("autoApprovePlanStage");
    expect(
      normalizeCreateSessionPayload(
        createSessionPayloadSchema.parse({ ...base, autoApprovePlanStage: false }),
      ),
    ).not.toHaveProperty("autoApprovePlanStage");
    expect(
      normalizeCreateSessionPayload(
        createSessionPayloadSchema.parse({ ...base, autoApprovePlanStage: true }),
      ),
    ).toMatchObject({ autoApprovePlanStage: true });
  });
});

describe("normalizeCreateSessionPayload", () => {
  it("keeps an empty prompt when a Linear issue is the work source", () => {
    const parsed = createSessionPayloadSchema.parse({
      linearIssueUrl: " https://linear.app/acme/issue/team-42/build-it ",
      selectedStageIds: [STAGE_ID],
      workspaceId: WORKSPACE_ID,
    });

    expect(normalizeCreateSessionPayload(parsed)).toMatchObject({
      linearIssueId: "TEAM-42",
      linearIssueUrl: "https://linear.app/acme/issue/team-42/build-it",
      promptMd: "",
      selectedStageIds: [STAGE_ID],
    });
  });
});

describe("extractLinearIssueId", () => {
  it("accepts Linear and custom Linear hosts", () => {
    expect(extractLinearIssueId("https://linear.app/acme/issue/TEAM-42/title")).toBe("TEAM-42");
    expect(extractLinearIssueId("https://custom.linear.app/acme/issue/team-42/title")).toBe(
      "TEAM-42",
    );
  });

  it("rejects lookalike hosts and non-issue paths", () => {
    expect(extractLinearIssueId("https://linear.app.example.com/acme/issue/TEAM-42")).toBeNull();
    expect(extractLinearIssueId("https://linear.app/acme/settings")).toBeNull();
  });
});
