import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  archiveSessionFromClient,
  createSessionFromClient,
  isSessionPhaseMutationResult,
  SessionAttachmentsChangedError,
  SessionCreationRejectedError,
  SessionOptionsChangedError,
  unarchiveSessionFromClient,
} from "@/features/sessions/client";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const phaseStatuses = ["in_progress", "awaiting_review", "approved", "rejected"];
const text = fc.oneof(fc.uuid(), fc.string());
const timestamp = fc
  .date({ max: new Date("2100-01-01"), min: new Date("2000-01-01"), noInvalidDate: true })
  .map((date) => date.toISOString());

const stage = fc.record({
  description: text,
  id: text,
  name: text,
  position: fc.integer(),
  slug: text,
});
const phaseResult: fc.Arbitrary<JsonObject> = fc
  .record({
    archivedAt: fc.option(timestamp),
    artifactVersion: fc.nat(),
    currentStage: stage,
    id: text,
    phaseStatus: fc.constantFrom(...phaseStatuses),
    rejectionCount: fc.nat(),
    updatedAt: timestamp,
  })
  .map((result) => ({ ...result, currentStageId: result.currentStage.id }));

const anyJson = fc.jsonValue({ maxDepth: 2 }).map((value) => value as Json);
/** JSON of any other type; `undefined` stands for a missing field. */
const not = (type: "number" | "string") =>
  fc.oneof(
    fc.constant(undefined),
    anyJson.filter((value) => typeof value !== type),
  );
const wrongStatus = fc.oneof(
  { arbitrary: not("string"), weight: 1 },
  {
    arbitrary: fc
      .oneof(
        fc.string(),
        fc.constantFrom("", "canceled", "running", "APPROVED", " approved", "approved "),
      )
      .filter((value) => !phaseStatuses.includes(value)),
    weight: 3,
  },
);
const wrongTopLevel = fc.record({
  archivedAt: not("string").filter((value) => value !== null),
  artifactVersion: not("number"),
  currentStage: not("number").filter((value) => value === null || typeof value !== "object"),
  currentStageId: not("string"),
  id: not("string"),
  phaseStatus: wrongStatus,
  rejectionCount: not("number"),
  updatedAt: not("string"),
});
const wrongStage = fc.record({
  description: not("string"),
  id: not("string"),
  name: not("string"),
  position: not("number"),
  slug: not("string"),
});

/** What the browser reads after the body crosses the network. */
const received = (body: unknown) => JSON.parse(JSON.stringify(body));

describe("isSessionPhaseMutationResult", () => {
  // Fix: 602aa53a (#925)
  it("accepts a complete result and rejects it once any one required field is missing or mistyped, including an unknown phase status or a non-string archive time", () => {
    fc.assert(
      fc.property(phaseResult, wrongTopLevel, wrongStage, text, (valid, top, inStage, otherId) => {
        expect(isSessionPhaseMutationResult(received(valid))).toBe(true);
        for (const [field, value] of Object.entries(top)) {
          const body = received({ ...valid, [field]: value });
          expect(isSessionPhaseMutationResult(body), `${field}: ${JSON.stringify(value)}`).toBe(
            false,
          );
        }
        const currentStage = valid.currentStage as JsonObject;
        for (const [field, value] of Object.entries(inStage)) {
          const body = received({ ...valid, currentStage: { ...currentStage, [field]: value } });
          expect(isSessionPhaseMutationResult(body), `currentStage.${field}`).toBe(false);
        }
        fc.pre(otherId !== valid.currentStageId);
        expect(isSessionPhaseMutationResult(received({ ...valid, currentStageId: otherId }))).toBe(
          false,
        );
      }),
    );
  });
});

describe("archive responses", () => {
  // Fix: 602aa53a (#925)
  it("are accepted, for archive and unarchive alike, only when they name the requested session", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.oneof(fc.uuid(), fc.string(), fc.constant(null), fc.constant(undefined)),
        fc.option(timestamp),
        fc.constantFrom(...phaseStatuses),
        timestamp,
        async (sessionId, otherId, archivedAt, phaseStatus, updatedAt) => {
          fc.pre(otherId !== sessionId);
          for (const mutate of [archiveSessionFromClient, unarchiveSessionFromClient]) {
            const body = { archivedAt, phaseStatus, updatedAt };
            fetchMock.mockResolvedValueOnce(Response.json({ ...body, id: sessionId }));
            await expect(mutate({ sessionId })).resolves.toEqual({ ...body, id: sessionId });
            fetchMock.mockResolvedValueOnce(Response.json({ ...body, id: otherId }));
            await expect(mutate({ sessionId })).rejects.toThrow();
          }
        },
      ),
    );
  });
});

/** Codes POST /api/sessions sends with a refusal. */
const creationCodes = [
  "factory_access_denied",
  "factory_archived",
  "factory_credential_unavailable",
  "factory_definition_required",
  "factory_execution_unready",
  "factory_pipeline_unavailable",
  "factory_profile_unavailable",
  "factory_repository_unavailable",
  "linear_issue_already_linked",
  "sandbox_capability_check_stale",
  "sandbox_connection_invalid",
  "sandbox_connection_missing",
  "session_attachments_changed",
  "session_options_changed",
  "session_request_conflict",
  "workspace_setup_required",
];

describe("createSessionFromClient", () => {
  const input = { promptMd: "Build it", workspaceId: "workspace-1" };

  // Fix: 602aa53a (#925)
  it("reports a refusal as final for every 4xx answer but a timeout, a request conflict included, and as unconfirmed for every other failure", async () => {
    const status = fc.oneof(
      fc.constantFrom(400, 401, 403, 404, 408, 409, 422, 429, 500, 502, 503),
      fc.integer({ max: 599, min: 400 }),
    );
    await fc.assert(
      fc.asyncProperty(status, fc.option(fc.string()), async (httpStatus, otherCode) => {
        const answers = [
          ...creationCodes.map((code) => ({ code, httpStatus })),
          { code: otherCode ?? undefined, httpStatus },
          { code: "session_request_conflict", httpStatus: 409 },
        ];
        for (const answer of answers) {
          fetchMock.mockResolvedValueOnce(
            Response.json({ code: answer.code, error: "Refused" }, { status: answer.httpStatus }),
          );
          const error = await createSessionFromClient(input).catch((reason: unknown) => reason);
          const final =
            error instanceof SessionCreationRejectedError ||
            error instanceof SessionOptionsChangedError ||
            error instanceof SessionAttachmentsChangedError;
          const label = `${answer.httpStatus} ${answer.code}`;
          expect(error, label).toBeInstanceOf(Error);
          expect(final, label).toBe(answer.httpStatus < 500 && answer.httpStatus !== 408);
          if (answer.httpStatus === 409 && answer.code === "session_request_conflict") {
            expect(error, label).toMatchObject({ code: "session_request_conflict" });
          }
        }
      }),
      { numRuns: 60 },
    );
  });

  // Fix: dad890e4 (#323)
  it("sends a request exactly when the input has a non-blank prompt or a non-blank Linear link", async () => {
    const blank = fc.constantFrom(undefined, null, "", " ", "\n\t ");
    const filled = fc.string({ minLength: 1 }).filter((value) => value.trim() !== "");
    const field = fc.oneof(
      blank.map((value) => ({ filled: false, value })),
      filled.map((value) => ({ filled: true, value })),
    );
    await fc.assert(
      fc.asyncProperty(field, field, filled, async (prompt, linear, link) => {
        const shapes = [
          { linear, prompt },
          { linear: { filled: true, value: link }, prompt: { filled: false, value: "" } },
        ];
        for (const shape of shapes) {
          fetchMock.mockClear();
          fetchMock.mockResolvedValue(Response.json({ canonicalUrl: "/s/1", number: 1 }));
          await createSessionFromClient({
            linearIssueUrl: shape.linear.value,
            promptMd: shape.prompt.value,
            workspaceId: "workspace-1",
          }).catch(() => undefined);
          expect(fetchMock).toHaveBeenCalledTimes(
            shape.prompt.filled || shape.linear.filled ? 1 : 0,
          );
        }
      }),
    );
  });
});
