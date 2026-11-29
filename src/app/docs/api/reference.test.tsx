import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { factoryReadRoutes } from "@/lib/factory-read-api/contracts";
import { factoryReadOpenApi } from "@/lib/factory-read-api/openapi";
import {
  factoryMutationResponseSchema,
  factoryMutationRoutes,
} from "@/lib/factory-session-mutations/contracts";

import FactoryApiReferencePage from "./page";
import {
  exampleIds,
  factoryApiPrefix,
  referenceOperations,
  type ReferenceOperation,
} from "./reference";

const reads = [
  ["listFactorySessions", "/sessions", "sessions"],
  ["getFactorySession", "/sessions/{sessionId}", "session"],
  ["listFactoryConversation", "/sessions/{sessionId}/conversation", "conversation"],
  ["listFactoryRuns", "/runs", "runs"],
  ["getFactoryRun", "/runs/{runId}", "run"],
  ["getFactoryArtifact", "/sessions/{sessionId}/artifacts/{artifactId}", "artifact"],
] as const;
const writes = [
  ["createFactorySession", "/sessions", "create", "sessions:create", 201],
  [
    "followUpFactorySession",
    "/sessions/{sessionId}/follow-ups",
    "follow_up",
    "sessions:follow-up",
    200,
  ],
  [
    "answerFactorySessionClarification",
    "/sessions/{sessionId}/clarifications/{clarificationId}/answers",
    "answer_clarification",
    "sessions:clarify",
    200,
  ],
  ["cancelFactorySession", "/sessions/{sessionId}/cancel", "cancel", "sessions:cancel", 200],
] as const;

const paths: Record<string, unknown> = factoryReadOpenApi.paths;
const operations = new Map(referenceOperations.map((operation) => [operation.id, operation]));

function documentedOperation(id: string) {
  const operation = operations.get(id);
  if (!operation) throw new Error(`Missing reference operation: ${id}`);
  return operation;
}

function fieldsAt(
  operation: ReferenceOperation,
  location: ReferenceOperation["fields"][number][1],
) {
  return operation.fields
    .filter((field) => field[1] === location)
    .map(([name]) => name)
    .sort();
}

function pathFields(shape: Record<string, unknown>) {
  return Object.keys(shape)
    .filter((name) => name !== "workspaceId" && name !== "factoryId")
    .sort();
}

it("keeps the reference to the ten operations at the agreed factory prefix", () => {
  expect(factoryApiPrefix).toBe("/api/v1/workspaces/{workspaceId}/factories/{factoryId}");
  expect(referenceOperations.map(({ id }) => id)).toEqual([...reads, ...writes].map(([id]) => id));
});

it.each(reads)(
  "keeps %s and its displayed fields aligned with the read contract",
  (id, suffix, key) => {
    const operation = documentedOperation(id);
    const route = factoryReadRoutes[key];
    expect(operation).toMatchObject({
      method: "GET",
      path: `${factoryApiPrefix}${suffix}`,
      suffix,
      scope: "sessions:read",
      status: 200,
    });
    expect(paths[operation.path]).toMatchObject({
      get: { operationId: id, responses: { "200": expect.anything() } },
    });
    expect(fieldsAt(operation, "Path")).toEqual(pathFields(route.params.shape));
    expect(fieldsAt(operation, "Query")).toEqual(Object.keys(route.query.shape).sort());
    expect(operation.body).toBeUndefined();
    expect(route.query.safeParse(operation.query ?? {}).success).toBe(true);
    expect(route.response.parse(operation.response)).toEqual(operation.response);
  },
);

it.each(writes)(
  "keeps %s and its examples aligned with the write contract",
  (id, suffix, key, scope, status) => {
    const operation = documentedOperation(id);
    const route = factoryMutationRoutes[key];
    expect(operation).toMatchObject({
      method: "POST",
      path: `${factoryApiPrefix}${suffix}`,
      suffix,
      scope,
      status,
    });
    expect(paths[operation.path]).toMatchObject({
      post: {
        operationId: id,
        "x-wallie-scope": scope,
        parameters: expect.arrayContaining([
          expect.objectContaining({
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: expect.objectContaining({ format: "uuid" }),
          }),
        ]),
        responses: { [status]: expect.anything() },
      },
    });
    expect(fieldsAt(operation, "Path")).toEqual(pathFields(route.params.shape));
    expect(fieldsAt(operation, "JSON")).toEqual(Object.keys(route.body.shape).sort());
    expect(operation.query).toBeUndefined();
    expect(route.body.safeParse(operation.body).success).toBe(true);
    expect(factoryMutationResponseSchema.parse(operation.response)).toEqual(operation.response);
  },
);

it("checks the documented pagination, creation options, and receipt assumptions", () => {
  const sessions = factoryReadRoutes.sessions;
  expect(sessions.response.parse({ items: [], nextCursor: null })).toEqual({
    items: [],
    nextCursor: null,
  });
  expect(sessions.query.safeParse({ limit: "50" }).success).toBe(true);
  expect(sessions.query.safeParse({ limit: "51" }).success).toBe(false);
  expect(
    factoryReadRoutes.conversation.query.safeParse({
      direction: "after",
      cursor: "example-resume-cursor",
    }).success,
  ).toBe(true);

  const body = documentedOperation("createFactorySession").body;
  const create = factoryMutationRoutes.create;
  const workflowSelection = { workflowId: exampleIds.stage, activationId: exampleIds.artifact };
  expect(create.body.parse({ ...body, workflowSelection }).draftSpecification).toBe(false);
  expect(
    create.body.safeParse({ ...body, workflowSelection, draftSpecification: true }).success,
  ).toBe(false);
  expect(paths[create.path]).toMatchObject({
    post: {
      responses: {
        "200": expect.anything(),
        "429": { headers: { "Retry-After": { schema: { type: "integer" } } } },
      },
    },
  });
});

it("renders each operation anchor and keeps example HTML literal", () => {
  const html = renderToStaticMarkup(<FactoryApiReferencePage />);

  expect(html.match(/<h1\b/g)).toHaveLength(1);
  expect(html).toContain("<h1>API reference</h1>");
  expect(html).toContain('href="/api/v1/openapi.json"');
  expect(html).toContain('href="/docs/quickstart#authentication"');
  for (const [id] of [...reads, ...writes]) {
    expect(html).toContain(`href="#${id}"`);
    expect(html).toContain(`<h2 id="${id}">`);
  }
  expect(html).toContain("&lt;p&gt;Check service health.&lt;/p&gt;");
  expect(html).not.toContain("<p>Check service health.</p>");
});

it("restricts each curl example to HTTPS and reads the token from a file descriptor", () => {
  const html = renderToStaticMarkup(<FactoryApiReferencePage />);

  expect(html.match(/--proto &#x27;=https&#x27;/g)).toHaveLength(reads.length + writes.length);
  expect(html.match(/--header @&lt;\(/g)).toHaveLength(reads.length + writes.length);
  expect(html).not.toContain("--header &quot;Authorization: Bearer");
});
