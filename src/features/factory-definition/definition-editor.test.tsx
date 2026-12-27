// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { FactoryDefinitionEditor } from "@/features/factory-definition/definition-editor";
import type { FactoryEditorHistory } from "@/features/factory-definition/editor-requests";
import type { CapabilityRepository } from "@/features/settings/sandbox-capability-section";
import type { CandidateSmokeTest } from "@/lib/factory-definitions/candidate-smoke-contracts";
import type {
  FactoryEditorDocument,
  FactoryEditorSnapshot,
} from "@/lib/factory-definitions/editor-contracts";
import {
  FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
  type SerialFactoryDefinition,
} from "@/lib/factory-definitions/schema";
import { mcpManifestScopeIds, type FactoryMcpManifest } from "@/lib/factory-mcp/manifest";
import type { FactorySecretBindingResponse } from "@/lib/factory-secret-bindings/contracts";
import { modelRoutingPolicySchema } from "@/lib/model-routing/contracts";
import type { RoutingDraftEvidence } from "@/lib/model-routing/draft-contracts";

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  search: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/definition",
  useRouter: () => ({ push: navigation.push }),
  useSearchParams: () => navigation.search,
}));

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const endpoint = `/api/workspaces/${id(1)}/factory-definition`;
const credentialsEndpoint = `/api/workspaces/${id(1)}/factories/${id(9)}/secret-bindings`;
const createdAt = "2026-11-15T20:00:00Z";

const source: SerialFactoryDefinition = {
  schemaVersion: 1,
  kind: "serial",
  pipeline: id(2),
  repository: id(3),
  sandboxProvider: "vercel",
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: null,
    concurrencyLimit: 1,
    stallTimeoutMs: 900_000,
    maxRetries: 3,
    maxTurns: 5,
  },
  executionPolicy: null,
  deliveryPolicy: null,
  skills: [],
  tools: [],
  operatingRulesMd: "",
  stages: [
    {
      id: id(4),
      slug: "plan",
      name: "Plan",
      description: "",
      promptTemplateMd: "Plan the session.",
      anyoneCanApprove: true,
      approverMemberIds: [],
    },
  ],
};

const freshSetup = {
  repositories: [{ id: id(3), fullName: "acme/project" }],
  hasPipeline: false,
  pipelineAvailable: false,
  enabledSandboxProviders: ["vercel"],
} satisfies NonNullable<FactoryEditorSnapshot["setup"]>;

const freshFactory: FactoryEditorSnapshot = {
  activationNumber: 0,
  published: null,
  draft: null,
  baseline: null,
  readySandboxProviders: ["vercel"],
  setup: freshSetup,
};

function document(
  number: number,
  kind: FactoryEditorDocument["kind"],
  source: SerialFactoryDefinition,
): FactoryEditorDocument {
  const {
    pipeline,
    repository,
    writableRepositories,
    readContextRepositories,
    executionPolicy,
    executionGrant,
    credentialBindingId,
    implementationAgent,
    deliveryPolicy,
    skills,
    tools,
    stages,
    agent,
    sandboxProvider,
    operatingRulesMd,
    schemaVersion,
    kind: workflowKind,
  } = source;
  return {
    id: id(number),
    kind,
    createdAt,
    digest: number.toString(16).repeat(64),
    sourceDraftId: kind === "revision" ? id(10) : null,
    source,
    bundle: {
      agent,
      sandboxProvider,
      operatingRulesMd,
      ...(schemaVersion === FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION
        ? { schemaVersion, scorerRevisionIds: source.scorerRevisionIds }
        : { schemaVersion }),
      kind: workflowKind,
      pipelineId: pipeline,
      repositoryId: repository,
      ...(writableRepositories ? { writableRepositoryIds: writableRepositories } : {}),
      ...(readContextRepositories ? { readContextRepositoryIds: readContextRepositories } : {}),
      executionPolicyRevisionId: executionPolicy,
      ...(executionGrant ? { executionGrant } : {}),
      ...(credentialBindingId ? { credentialBindingId } : {}),
      ...(implementationAgent
        ? {
            implementationAgent: {
              agentId: id(30),
              promptRevisionId: implementationAgent,
              promptMd: "Build the approved task.",
              promptSha256: "a".repeat(64),
            },
          }
        : {}),
      deliveryPolicyRevisionId: deliveryPolicy,
      skillIds: skills,
      toolIds: tools,
      operatingRuleStageIds: [],
      stages: stages.map((stage) => ({ ...stage, previousStageIds: [] })),
      ...(source.modelRouting ? { modelRouting: source.modelRouting } : {}),
    },
  };
}

const published = document(5, "revision", source);
const draft = document(6, "draft", source);
const routingPolicyDraft = document(6, "draft", {
  ...source,
  modelRouting: modelRoutingPolicySchema.parse({
    version: 1,
    taskClasses: [{ id: id(70), slug: "plan", name: "Planning" }],
    rules: [
      {
        id: id(71),
        taskClassId: id(70),
        configuration: {
          agentId: id(72),
          definitionRevisionId: id(73),
          experimentId: id(74),
          qualificationId: id(75),
          modelKey: "openai/gpt-5.5",
          harness: "codex",
          workerRuntime: "node",
        },
        constraints: {
          qualityFloorBps: 8_000,
          minResolvedTrials: 5,
          maxMeanCostUsd: null,
          maxLatencyMs: null,
          minConfidenceBps: null,
        },
        onUnavailable: { kind: "escalate" },
      },
    ],
    onUnmatched: { kind: "escalate" },
  }),
});

const planningEvidenceRule = () => routingPolicyDraft.source.modelRouting!.rules[0];
const planningEvidence: RoutingDraftEvidence = {
  version: 1,
  experimentId: id(74),
  candidateKey: "a".repeat(64),
  suite: { id: id(78), revisionId: id(79), purpose: "holdout", name: "Delivery suite" },
  scorerRevisionId: id(80),
  scorerName: "Delivery scorer",
  taskClassName: "Planning",
  definitionDigest: draft.digest,
  replayPolicyRevisionId: id(81),
  replayPolicyDigest: "b".repeat(64),
  ruleId: id(71),
  capturedAt: createdAt,
  qualityPassRateBps: 9_000,
  resolvedTrials: 12,
  measuredMeanCostUsd: "0.08",
  constraints: routingPolicyDraft.source.modelRouting!.rules[0].constraints,
  p95WallLatencyMs: null,
  isRecommended: true,
};
const reviewedRoutingDraft: FactoryEditorDocument = {
  ...routingPolicyDraft,
  routingDraftReceipts: [planningEvidence],
};

it("shows the working draft's routing evidence until a historical revision is selected", async () => {
  setup({
    initialDraft: {
      ...draft,
      routingDraftReceipts: [
        {
          version: 1,
          experimentId: id(77),
          candidateKey: "a".repeat(64),
          suite: { id: id(78), revisionId: id(79), purpose: "holdout", name: "Delivery suite" },
          scorerRevisionId: id(80),
          scorerName: "Delivery scorer",
          taskClassName: "Invoice delivery",
          definitionDigest: draft.digest,
          replayPolicyRevisionId: id(81),
          replayPolicyDigest: "b".repeat(64),
          ruleId: id(82),
          capturedAt: createdAt,
          qualityPassRateBps: 9_000,
          resolvedTrials: 12,
          measuredMeanCostUsd: "0.08",
          constraints: {
            qualityFloorBps: 8_000,
            minResolvedTrials: 5,
            maxMeanCostUsd: null,
            maxLatencyMs: null,
            minConfidenceBps: null,
          },
          p95WallLatencyMs: null,
          isRecommended: true,
        },
      ],
    },
  });
  const evidenceHeading = { name: "Routing draft evidence" };
  expect(await screen.findByRole("heading", evidenceHeading)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open exact comparison configuration" })).toHaveAttribute(
    "href",
    expect.stringContaining(`/comparisons/${id(77)}`),
  );

  fireEvent.click(screen.getByRole("button", { name: /Release #1/ }));
  await screen.findByRole("button", { name: "Roll back to this revision" });
  expect(screen.queryByRole("heading", evidenceHeading)).toBeNull();
});

it("shows the empty MCP configuration for a definition without bindings", async () => {
  setup();
  expect(await screen.findByRole("heading", { name: "MCP tool manifest" })).toBeVisible();
  expect(
    screen.getByText("Empty MCP manifest. Add a tool binding, then validate or save the draft."),
  ).toBeVisible();
});

it("links execution grant review to the Access section that lists grants", async () => {
  setup();
  const link = await screen.findByRole("link", { name: "Review execution grants (new tab)" });
  expect(link.getAttribute("href")).toMatch(
    /^\/w\/acme\/governance(\?factory=[^#]+)?#execution-grants$/,
  );
});

it("inspects the exact saved MCP revision and operations with its opaque secret binding", async () => {
  const manifest: FactoryMcpManifest = {
    agentId: id(30),
    servers: [
      {
        serverId: id(70),
        serverSlug: "inventory",
        toolRevisionId: id(71),
        revisionNumber: 3,
        endpoint: "https://approved.example.test/mcp",
        operations: ["read_item"],
        auth: { kind: "bearer", secretBindingId: id(72) },
      },
    ],
  };
  const saved = document(6, "draft", {
    ...source,
    implementationAgent: id(73),
    executionPolicy: id(74),
    executionGrant: { id: id(75), version: 1 },
    mcpBindings: [{ toolRevisionId: id(71), operations: ["read_item"], secretBindingId: id(72) }],
  });
  setup({
    initialDraft: {
      ...saved,
      bundle: {
        ...saved.bundle,
        mcpManifest: manifest,
        toolIds: mcpManifestScopeIds(manifest.servers),
      },
    },
    credentials: { binding: null, availableBinding: null, grantMatches: true, eligibleSecrets: [] },
  });
  const servers = await screen.findByRole("list", { name: "Approved MCP servers" });
  expect(within(servers).getByRole("heading", { name: "inventory · Revision 3" })).toBeVisible();
  expect(within(servers).getByText("read_item")).toBeVisible();
  expect(within(servers).getByText(id(72))).toBeVisible();
  expect(within(servers).queryByRole("link")).toBeNull();
});

const previous = document(7, "revision", {
  ...source,
  sandboxProvider: "e2b",
  operatingRulesMd: "Earlier rule.",
});
const activation = (document: FactoryEditorDocument, number: number) => ({
  id: id(100 + number),
  revisionId: document.id,
  activationNumber: number,
  previousActivationNumber: number === 1 ? null : number - 1,
  createdAt,
});

function receipt(
  doc: FactoryEditorDocument,
  status: CandidateSmokeTest["status"],
  suffix: number,
): CandidateSmokeTest {
  return {
    id: id(suffix),
    target: { kind: doc.kind, id: doc.id },
    definitionDigest: doc.digest,
    baseActivationNumber: 2,
    policyVersion: 1,
    status,
    createdAt,
    finishedAt: status === "running" ? null : createdAt,
    evidence:
      status === "passed"
        ? {
            stageCount: 1,
            completedStageCount: 1,
            stages: [{ stageId: id(4), promptDigest: "b".repeat(64) }],
          }
        : null,
    error: status === "failed" ? "The serial test failed." : null,
  };
}

function setup({
  selection = null,
  initialActivationNumber = 2,
  initialDraftPasses = true,
  initialDraft = draft,
  initialPublished = published,
  initialSnapshot,
  setupRepositories = [],
  setupMutation,
  setupAudit,
  previewResponse,
  draftResponse,
  publishResponse,
  rollbackResponse,
  activationEvidence,
  readSnapshot,
  readHistory,
  repositories = [{ id: id(3), fullName: "acme/project", isArchived: false }],
  credentials,
  routingPreview,
  editorProps,
  readSelection,
  readCapability,
  rejectPublish,
  eligibilityBlocker,
}: {
  selection?: Parameters<typeof FactoryDefinitionEditor>[0]["selection"];
  initialActivationNumber?: number;
  initialDraftPasses?: boolean;
  initialDraft?: FactoryEditorDocument;
  initialPublished?: FactoryEditorDocument;
  initialSnapshot?: FactoryEditorSnapshot;
  setupRepositories?: { id: string; fullName: string }[];
  setupMutation?: (body: Record<string, unknown>) => {
    snapshot?: FactoryEditorSnapshot;
    response: Response;
  };
  setupAudit?: unknown[];
  previewResponse?: Response;
  draftResponse?: (saved: FactoryEditorDocument) => Response | undefined;
  publishResponse?: (published: FactoryEditorDocument) => Response;
  rollbackResponse?: Response;
  activationEvidence?: FactoryEditorDocument["activationEvidence"];
  readSnapshot?: (snapshot: FactoryEditorSnapshot) => Response | undefined;
  readHistory?: (snapshot: FactoryEditorSnapshot) => FactoryEditorHistory | undefined;
  repositories?: CapabilityRepository[];
  credentials?: FactorySecretBindingResponse;
  routingPreview?: (body: Record<string, unknown>) => Response;
  editorProps?: Partial<Parameters<typeof FactoryDefinitionEditor>[0]>;
  readSelection?: (
    query: URLSearchParams,
    signal: RequestInit["signal"],
  ) => Promise<Response> | undefined;
  readCapability?: (query: URLSearchParams) => Response;
  rejectPublish?: Response;
  eligibilityBlocker?: { reason: string; blocker: string; canTest: boolean };
} = {}) {
  let snapshot: FactoryEditorSnapshot = initialSnapshot ?? {
    activationNumber: initialActivationNumber,
    published: initialPublished,
    draft: initialDraft,
    baseline: null,
    readySandboxProviders: ["vercel"],
    sandboxProviders: [{ provider: "vercel", connectionRevision: "vercel-current" }],
  };
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const records = new Map(
    [initialPublished, previous, initialDraft].map((document) => [document.id, document]),
  );
  const reads: string[] = [];
  const capabilityReads: string[] = [];
  const executionProfileReads: string[] = [];
  const credentialReads: string[] = [];
  const tests = new Map<string, CandidateSmokeTest[]>([
    [initialDraft.id, initialDraftPasses ? [receipt(initialDraft, "passed", 41)] : []],
    [
      previous.id,
      [{ ...receipt(previous, "passed", 42), baseActivationNumber: initialActivationNumber }],
    ],
  ]);
  let testCount = 50;
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, "http://localhost");
    if (pathname === credentialsEndpoint) {
      credentialReads.push(url);
      return Response.json(credentials);
    }
    if (pathname === `${endpoint}/execution-profile`) {
      executionProfileReads.push(url);
      const id = searchParams.get("draftId") ?? searchParams.get("revisionId");
      const candidate = id ? records.get(id) : null;
      if (!candidate) return Response.json({ error: "Definition unavailable." }, { status: 404 });
      const { provider, model, effort } = candidate.bundle.agent;
      return Response.json({
        profile: {
          provider,
          model,
          effort,
          sandboxProvider: candidate.bundle.sandboxProvider,
          credentialAuthority: { kind: "human", memberId: null },
        },
        readiness: {
          status: "checked",
          credential: { status: "ready" },
          sandbox: {
            status: "unavailable",
            reason: "Run a capability check for the primary repository.",
            code: "check_missing",
          },
        },
      });
    }
    if (pathname === `${endpoint}/capability-check`) {
      if (options?.method !== "POST") {
        capabilityReads.push(url);
        return readCapability?.(searchParams) ?? Response.json({ check: null });
      }
      const body = JSON.parse(String(options.body));
      requests.push({ path: pathname, body });
      return Response.json({
        check: {
          id: id(41),
          checkedAt: createdAt,
          capabilities: {},
          githubRepositoryId: body.repositoryId,
          sandboxProvider: "vercel",
          sandboxConnectionRevision: "vercel-current",
          status: "success",
        },
      });
    }
    if (pathname.startsWith(`${endpoint}/candidate-tests`)) {
      if (options?.method === "POST") {
        const body = JSON.parse(String(options.body));
        requests.push({ path: pathname, body });
        const candidate = records.get(body.target.id);
        if (!candidate) throw new Error("Unknown candidate");
        const running = receipt(candidate, "running", testCount++);
        tests.set(candidate.id, [running, ...(tests.get(candidate.id) ?? [])]);
        return Response.json({ test: running }, { status: 202 });
      }
      const testId = pathname.split("/").at(-1);
      const targetId = searchParams.get("targetId") ?? "";
      reads.push(url);
      const matches = (tests.get(targetId) ?? []).filter(
        ({ definitionDigest }) => definitionDigest === searchParams.get("digest"),
      );
      if (testId !== "candidate-tests") {
        return Response.json({ test: matches.find(({ id }) => id === testId) });
      }
      const latest = matches[0];
      const eligible =
        latest?.status === "passed" && latest.baseActivationNumber === snapshot.activationNumber;
      return Response.json({
        tests: matches.map((test) => ({ ...test, evidence: null })),
        eligibility: {
          eligible,
          reason: eligible ? null : "A current passing smoke test is required.",
          activationNumber: snapshot.activationNumber,
          testId: null,
          canTest: true,
          blocker: eligible ? null : "test",
          ...(eligible ? {} : eligibilityBlocker),
        },
      });
    }
    if (options?.method !== "POST") {
      if (pathname.endsWith("/audit")) return Response.json({ events: setupAudit ?? [] });
      if (pathname === `${endpoint}/setup`) {
        return Response.json({ repositories: setupRepositories });
      }
      if (pathname === endpoint) {
        const currentActivation = snapshot.published
          ? activation(snapshot.published, snapshot.activationNumber)
          : null;
        return Response.json(
          readHistory?.(snapshot) ?? {
            factoryId: id(9),
            currentActivation,
            activations: currentActivation ? [currentActivation, activation(previous, 1)] : [],
            nextBeforeActivationNumber: null,
          },
        );
      }
      const selection = searchParams.get("revisionId") ?? searchParams.get("draftId");
      const deferred = selection ? readSelection?.(searchParams, options?.signal) : undefined;
      if (deferred) return deferred;
      if (pathname === `${endpoint}/editor` && !selection) {
        const response = readSnapshot?.(snapshot);
        if (response) return response;
      }
      const document = selection ? records.get(selection) : undefined;
      return Response.json(
        selection
          ? {
              document:
                document && searchParams.has("includeActivationEvidence")
                  ? { ...document, activationEvidence }
                  : document,
            }
          : { snapshot },
      );
    }

    const body = JSON.parse(String(options.body));
    requests.push({ path: pathname, body });
    if (body.expectedActivationNumber !== snapshot.activationNumber) {
      return Response.json({ error: "The activation changed." }, { status: 409 });
    }
    if (pathname === `${endpoint}/setup` && setupMutation) {
      const result = setupMutation(body);
      snapshot = result.snapshot ?? snapshot;
      return result.response;
    }
    if (pathname === `${endpoint}/routing-preview`) {
      const current = snapshot.draft;
      if (!current || current.id !== body.draftId) {
        return Response.json({ error: "The draft changed." }, { status: 409 });
      }
      return (
        routingPreview?.(body) ??
        Response.json({ draftId: current.id, draftDigest: current.digest, decision: null })
      );
    }
    if (body.action === "rollback") {
      const selected = records.get(body.revisionId);
      if (!selected) throw new Error("Unknown revision");
      snapshot = {
        ...snapshot,
        published: selected,
        draft: null,
        activationNumber: snapshot.activationNumber + 1,
      };
      return (
        rollbackResponse ??
        Response.json({ activation: activation(selected, snapshot.activationNumber) })
      );
    }
    if (body.action === "publish" || body.action === "activate-routing") {
      if (body.draftId !== snapshot.draft?.id || !snapshot.draft) {
        return Response.json({ error: "The draft changed." }, { status: 409 });
      }
      if (body.action === "publish" && rejectPublish) return rejectPublish;
      const next = {
        ...snapshot.draft,
        id: id(11),
        kind: "revision" as const,
        sourceDraftId: snapshot.draft.id,
      };
      records.set(next.id, next);
      snapshot = {
        ...snapshot,
        published: next,
        draft: null,
        activationNumber: 3,
        ...(body.action === "activate-routing" ? { routingMode: "active" } : {}),
        ...(body.canary
          ? {
              routingCanary: {
                ...body.canary,
                id: id(83),
                activationNumber: 3,
                baselineActivationNumber: 2,
                taskClassSlug: "plan",
                candidateRevisionId: next.id,
                baselineRevisionId: published.id,
                minimumSupport: 5,
                createdAt,
              },
            }
          : {}),
      };
      return body.action === "activate-routing"
        ? Response.json({ activation: activation(next, 3) })
        : (publishResponse?.(next) ??
            Response.json({
              snapshot: { activationNumber: 3, published: { id: next.id, digest: next.digest } },
            }));
    }
    if (body.expectedDraftId !== (snapshot.draft?.id ?? null)) {
      return Response.json({ error: "The draft changed." }, { status: 409 });
    }
    const nextSource =
      body.source.kind === "json" ? JSON.parse(body.source.text) : body.source.value;
    const next = document(8, "draft", nextSource);
    if (pathname.endsWith("/editor")) return previewResponse ?? Response.json({ content: next });
    snapshot = { ...snapshot, draft: next };
    records.set(next.id, next);
    return (
      draftResponse?.(next) ??
      Response.json({
        draft: {
          id: next.id,
          baseActivationNumber: body.expectedActivationNumber,
          canonicalDigest: next.digest,
        },
      })
    );
  });

  const editorView = (urlSelection = selection) => (
    <FactoryDefinitionEditor
      repositories={repositories}
      selection={urlSelection}
      workspaceId={id(1)}
      workspaceSlug="acme"
      {...editorProps}
    />
  );
  const renderEditor = () => render(editorView(), { wrapper: PortalRootProvider });
  return {
    editor: renderEditor(),
    editorView,
    renderEditor,
    requests,
    reads,
    capabilityReads,
    executionProfileReads,
    credentialReads,
    completeTest(targetId: string, status: "passed" | "failed") {
      const list = tests.get(targetId);
      const doc = records.get(targetId);
      if (!doc || !list?.[0]) throw new Error("No running test");
      tests.set(targetId, [{ ...receipt(doc, status, 99), id: list[0].id }, ...list.slice(1)]);
      fireEvent(window, new Event("focus"));
    },
    updateReadyProviders(readySandboxProviders: FactoryEditorSnapshot["readySandboxProviders"]) {
      snapshot = { ...snapshot, readySandboxProviders };
    },
    advanceActivation(refresh = true, active = snapshot.published) {
      snapshot = {
        ...snapshot,
        published: active,
        activationNumber: snapshot.activationNumber + 1,
      };
      if (refresh) fireEvent(window, new Event("focus"));
    },
    updateDraft(change: Partial<Omit<SerialFactoryDefinition, "schemaVersion">>, number = 10) {
      const next = document(number, "draft", { ...(snapshot.draft?.source ?? source), ...change });
      snapshot = { ...snapshot, draft: next };
      records.set(next.id, next);
      return next;
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  navigation.push.mockReset();
  navigation.search = new URLSearchParams();
});

it("does not offer Create pipeline when a different pipeline already exists", async () => {
  setup({
    initialSnapshot: {
      ...freshFactory,
      draft,
      setup: { ...freshSetup, hasPipeline: true },
    },
  });
  expect(await screen.findByText(/The selected pipeline is unavailable/)).toBeVisible();
  const panel = within(screen.getByRole("region", { name: "Setup" }));
  expect(panel.queryByRole("button", { name: "Create pipeline" })).not.toBeInTheDocument();
  expect(panel.queryByText(/Publish a tested draft/)).not.toBeInTheDocument();
});

it("creates the first pipeline and can return from its unchanged empty JSON source", async () => {
  const { requests } = setup({
    initialSnapshot: freshFactory,
    setupMutation: () => ({
      response: Response.json({ id: id(2) }, { status: 201 }),
      snapshot: {
        ...freshFactory,
        baseline: { source: { ...source, stages: [] } },
        setup: { ...freshSetup, hasPipeline: true, pipelineAvailable: true },
      },
    }),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Create pipeline" }));
  expect(await screen.findByRole("button", { name: "Add stage" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "JSON source" }));
  const json = screen.getByLabelText<HTMLTextAreaElement>("Definition JSON");
  expect(JSON.parse(json.value)).toEqual({ ...source, stages: [] });
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Structured" }));
  expect(screen.getByRole("button", { name: "Add stage" })).toBeVisible();
  expect(requests).toEqual([
    {
      path: `${endpoint}/setup`,
      body: { action: "create-pipeline", expectedActivationNumber: 0, expectedDraftId: null },
    },
  ]);
});

it("reads back a committed assignment after an ambiguous response without retrying", async () => {
  const spare = { id: id(73), fullName: "acme/project" };
  const { requests } = setup({
    initialSnapshot: { ...freshFactory, setup: { ...freshSetup, repositories: [] } },
    setupRepositories: [spare],
    setupAudit: [
      {
        action: "factory.repository_assigned",
        detail: {
          previousRepositoryId: spare.id,
          repositoryId: freshSetup.repositories[0]!.id,
        },
      },
    ],
    setupMutation: () => ({
      response: Response.json({ error: "Gateway timeout." }, { status: 504 }),
      snapshot: freshFactory,
    }),
  });
  fireEvent.change(await screen.findByRole("combobox", { name: "Connected repository" }), {
    target: { value: spare.id },
  });
  fireEvent.click(screen.getByRole("button", { name: "Assign repository" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check change status" }));
  expect(
    await screen.findByText("The selected repository is now assigned to this factory."),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Create pipeline" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Assign repository" })).not.toBeInTheDocument();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.body).toMatchObject({ action: "assign-repository", repositoryId: spare.id });
});

it("blocks another setup attempt until a manual reload can read the current state", async () => {
  let readUnavailable = false;
  const { requests } = setup({
    initialSnapshot: freshFactory,
    setupMutation: () => {
      readUnavailable = true;
      throw new TypeError("Network connection lost.");
    },
    readSnapshot: () =>
      readUnavailable
        ? Response.json({ error: "Definition unavailable." }, { status: 503 })
        : undefined,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Create pipeline" }));
  expect(await screen.findByText(/Check Setup before trying again/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Create pipeline" })).toBeDisabled();
  expect(requests).toHaveLength(1);

  readUnavailable = false;
  fireEvent.click(screen.getByRole("button", { name: "Check change status" }));
  expect(await screen.findByText(/exact result is still unconfirmed/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Create pipeline" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Review latest definition" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Create pipeline" })).toBeEnabled(),
  );
  expect(requests).toHaveLength(1);
});

it("keeps the draft acknowledgement when its read fails and preserves newer JSON edits", async () => {
  let firstRead = true;
  const { requests } = setup({
    readSnapshot: (snapshot) => {
      if (!firstRead || snapshot.draft?.id !== id(8)) return;
      firstRead = false;
      return Response.json({ error: "Read unavailable." }, { status: 503 });
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "JSON source" }));
  const text = screen.getByRole("textbox", { name: "Definition JSON" });
  fireEvent.change(text, {
    target: { value: JSON.stringify({ ...source, operatingRulesMd: "Saved text" }) },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved. Check the saved revision before continuing.");
  const updated = JSON.stringify({ ...source, operatingRulesMd: "Newer unsaved text" });
  fireEvent.change(text, { target: { value: updated } });
  fireEvent.click(screen.getByRole("button", { name: "Check change status" }));
  await screen.findByText("Draft saved. The release hasn’t changed.");
  expect(text).toHaveValue(updated);
  expect(screen.getByText("Unsaved edits")).toBeVisible();
  expect(
    requests.filter(({ body }) => body.action === "draft").map(({ body }) => body),
  ).toMatchObject([
    {
      expectedDraftId: draft.id,
      source: { kind: "json", text: JSON.stringify({ ...source, operatingRulesMd: "Saved text" }) },
    },
  ]);
  expect(firstRead).toBe(false);
});

it.each(["acknowledged", "transport"] as const)(
  "clears unchanged edits when the checked %s save is still current",
  async (kind) => {
    let firstRead = true;
    const { requests } = setup({
      draftResponse: () =>
        kind === "transport"
          ? Response.json({ error: "Response lost." }, { status: 504 })
          : undefined,
      readSnapshot: ({ draft }) => {
        if (kind !== "acknowledged" || !firstRead || draft?.id !== id(8)) return;
        firstRead = false;
        return Response.json({ error: "Read unavailable." }, { status: 503 });
      },
    });
    const model = await screen.findByRole("textbox", { name: "Model" });
    fireEvent.change(model, { target: { value: "gpt-5.6" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check change status" }));
    await screen.findByText(
      kind === "transport"
        ? "The saved draft matches what you submitted. The release hasn’t changed."
        : "Draft saved. The release hasn’t changed.",
    );
    expect(model).toHaveValue("gpt-5.6");
    expect(screen.queryByText("Unsaved edits")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
    expect(requests.filter(({ body }) => body.action === "draft")).toHaveLength(1);
  },
);

it("opens the current draft when an acknowledged save has already been superseded", async () => {
  const exactRead = vi.fn();
  const { requests, updateDraft } = setup({
    draftResponse: () => {
      updateDraft({ agent: { ...source.agent, model: "gpt-5.4" } });
      return undefined;
    },
    readSelection: (query) => {
      if (query.has("draftId")) exactRead(query.get("draftId"));
      return undefined;
    },
  });
  const model = await screen.findByRole("textbox", { name: "Model" });
  fireEvent.change(model, { target: { value: "gpt-5.6" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved. The current draft or release has changed since then.");
  expect(exactRead).toHaveBeenCalledExactlyOnceWith(id(8));
  expect(model).toHaveValue("gpt-5.4");
  expect(screen.queryByText("Unsaved edits")).not.toBeInTheDocument();
  expect(requests.filter(({ body }) => body.action === "draft")).toHaveLength(1);
});

it.each(["snapshot", "history"] as const)(
  "qualifies an acknowledged publication when the first %s read is older",
  async (older) => {
    let snapshots = 0;
    let histories = 0;
    const { requests } = setup({
      readSnapshot: (snapshot) => {
        if (snapshot.activationNumber !== 3 || (++snapshots === 1 && older === "snapshot")) return;
        return Response.json({
          snapshot: { ...snapshot, activationNumber: 4, published: previous },
        });
      },
      readHistory: ({ activationNumber, published: saved }) => {
        if (activationNumber !== 3 || !saved || (++histories === 1 && older === "history")) return;
        const currentActivation = activation(previous, 4);
        return {
          factoryId: id(9),
          currentActivation,
          activations: [
            currentActivation,
            activation(saved, 3),
            activation(published, 2),
            activation(previous, 1),
          ],
          nextBeforeActivationNumber: null,
        };
      },
    });
    const review = await screen.findByRole("button", { name: "Review publication" });
    await waitFor(() => expect(review).toBeEnabled());
    fireEvent.click(review);
    const dialog = within(await screen.findByRole("alertdialog", { name: "Publish this draft?" }));
    fireEvent.click(dialog.getByRole("button", { name: "Publish draft" }));
    await screen.findByText("Draft published. A newer release is now current.");
    expect(screen.getByRole("button", { name: /Release #4, .*current/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /Release #3/ })).not.toHaveAccessibleName(/current/);
    expect([snapshots, histories]).toEqual(older === "snapshot" ? [2, 1] : [1, 2]);
    expect(requests.filter(({ body }) => body.action === "publish")).toHaveLength(1);
  },
);

it.each(["publish", "rollback"] as const)(
  "checks a lost publish against exact %s evidence without another POST",
  async (type) => {
    const draft = document(6, "draft", source);
    const { requests } = setup({
      initialDraft: draft,
      publishResponse: () => Response.json({ error: "Gateway lost response." }, { status: 504 }),
      activationEvidence: {
        rollbackTargetActivationNumber: type === "rollback" ? 1 : null,
        routingMode: "shadow",
        canary: null,
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Release #1/ }));
    expect(await screen.findByRole("button", { name: "Roll back to this revision" })).toBeVisible();
    const review = await screen.findByRole("button", { name: "Review publication" });
    await waitFor(() => expect(review).toBeEnabled());
    fireEvent.click(review);
    const dialog = within(await screen.findByRole("alertdialog", { name: "Publish this draft?" }));
    fireEvent.click(dialog.getByRole("button", { name: "Publish draft" }));
    await screen.findByText("Couldn’t confirm this change. Check its status before trying again.");
    expect(
      screen.queryByRole("button", { name: "Roll back to this revision" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check change status" }));
    await screen.findByText(
      type === "publish"
        ? "This draft was published as release #3."
        : /The exact result is still unconfirmed/i,
    );
    expect(requests.filter(({ body }) => body.action === "publish")).toHaveLength(1);
  },
);

it("keeps a write unconfirmed but allows review when only exact activation evidence is unavailable", async () => {
  let workspaceUnavailable = false;
  const readEvidence = vi.fn();
  const { requests } = setup({
    publishResponse: () => Response.json({ error: "Gateway lost response." }, { status: 504 }),
    readSnapshot: () =>
      workspaceUnavailable
        ? Response.json({ error: "Current definition unavailable." }, { status: 503 })
        : undefined,
    readSelection: (query) => {
      if (!query.has("includeActivationEvidence")) return;
      readEvidence(query.get("activationNumber"));
      return Promise.resolve(Response.json({ error: "Evidence unavailable." }, { status: 503 }));
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: /Release #1/ }));
  const publish = await screen.findByRole("button", { name: "Review publication" });
  await waitFor(() => expect(publish).toBeEnabled());
  fireEvent.click(publish);
  const dialog = within(await screen.findByRole("alertdialog", { name: "Publish this draft?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Publish draft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check change status" }));
  await screen.findByText(/The exact result is still unconfirmed/);
  expect(readEvidence).toHaveBeenCalledExactlyOnceWith("3");
  expect(screen.getByRole("button", { name: /Release #3, .*current/ })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Roll back to this revision" }),
  ).not.toBeInTheDocument();

  const reviewLatest = screen.getByRole("button", { name: "Review latest definition" });
  workspaceUnavailable = true;
  fireEvent.click(reviewLatest);
  await screen.findByText("Couldn’t load the definition data. Try again.");
  expect(
    screen.queryByRole("button", { name: "Roll back to this revision" }),
  ).not.toBeInTheDocument();

  workspaceUnavailable = false;
  fireEvent.click(reviewLatest);
  await screen.findByText("Latest definition loaded. The earlier change is still unconfirmed.");
  expect(screen.queryByRole("button", { name: "Check change status" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Roll back to this revision" })).toBeDisabled();
  expect(requests.map(({ body }) => body.action)).toEqual(["publish"]);
});

it("shows credential rotation status and saves only the selected binding reference", async () => {
  const bindingId = id(32);
  const { requests } = setup({
    initialDraft: document(6, "draft", {
      ...source,
      executionGrant: { id: id(28), version: 1 },
      executionPolicy: id(29),
      implementationAgent: id(31),
    }),
    credentials: {
      binding: {
        id: bindingId,
        version: 1,
        status: "ready",
        materialRevision: 3,
        rotatedAt: createdAt,
        secretKey: "FIXTURE_SERVICE_API_KEY",
      },
      availableBinding: null,
      grantMatches: true,
      eligibleSecrets: [],
    },
  });
  expect(await screen.findByText(/Material revision 3/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Rotate in workspace secrets" })).toHaveAttribute(
    "href",
    "/w/acme/workspace/integrations#workspace-secrets",
  );
  fireEvent.click(screen.getByRole("button", { name: "Add binding to draft" }));
  fireEvent.click(screen.getByRole("button", { name: "JSON source" }));
  const json = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Definition JSON" });
  expect(JSON.parse(json.value)).toEqual({
    ...source,
    executionGrant: { id: id(28), version: 1 },
    executionPolicy: id(29),
    implementationAgent: id(31),
    credentialBindingId: bindingId,
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved. The release hasn’t changed.");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.body).toMatchObject({
    action: "draft",
    source: { kind: "json" },
  });
});

it("uses the upstream provider from the saved OpenCode model for service credentials", async () => {
  const { credentialReads } = setup({
    initialDraft: document(6, "draft", {
      ...source,
      agent: {
        ...source.agent,
        provider: "opencode",
        model: "openrouter/anthropic/claude-sonnet-4",
      },
      executionGrant: { id: id(28), version: 1 },
      executionPolicy: id(29),
      implementationAgent: id(31),
    }),
    credentials: { binding: null, availableBinding: null, grantMatches: true, eligibleSecrets: [] },
  });
  expect(await screen.findByText("openrouter", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Open workspace secrets" })).toHaveAttribute(
    "href",
    "/w/acme/workspace/integrations#workspace-secrets",
  );
  await waitFor(() => expect(credentialReads).toHaveLength(1));
  const query = new URL(credentialReads[0] ?? "/", "http://localhost").searchParams;
  expect(query.get("openCodeProviderId")).toBe("openrouter");
});

it("keeps a stage runtime when switching between JSON and structured editing", async () => {
  setup();
  await screen.findByRole("textbox", { name: "Model" });
  const stageAgent = { provider: "claude-code", model: "claude-sonnet-4-6", effort: null };
  fireEvent.click(screen.getByRole("button", { name: "JSON source" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Definition JSON" }), {
    target: {
      value: JSON.stringify({
        ...source,
        stages: [{ ...source.stages[0], agent: stageAgent }],
      }),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Structured" }));
  const runtime = within(await screen.findByRole("group", { name: "Runtime" }, { timeout: 3_000 }));
  expect(runtime.getByRole("radio", { name: "Choose a runtime for this stage" })).toBeChecked();
  expect(runtime.getByRole("textbox", { name: "Model" })).toHaveValue("claude-sonnet-4-6");

  fireEvent.click(screen.getByRole("button", { name: "JSON source" }));
  const json = JSON.parse(
    (screen.getByRole("textbox", { name: "Definition JSON" }) as HTMLTextAreaElement).value,
  ) as SerialFactoryDefinition;
  expect(json.stages[0]?.agent).toEqual(stageAgent);
});

it("round-trips source edits with scorer pins and publishes the exact saved draft", async () => {
  const { requests, completeTest } = setup();
  const scorerRevisionIds = [id(76)];
  await screen.findByRole("textbox", { name: "Model" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Review publication" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "JSON source" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Definition JSON" }), {
    target: {
      value: JSON.stringify({
        ...source,
        schemaVersion: FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
        scorerRevisionIds,
        agent: { ...source.agent, model: "gpt-5.6" },
      }),
    },
  });
  expect(screen.getByRole("button", { name: "Review publication" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Structured" }));
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "Model" })).toHaveValue("gpt-5.6"),
  );
  expect(requests[0]).toMatchObject({
    path: `${endpoint}/editor`,
    body: { expectedActivationNumber: 2, expectedDraftId: draft.id, source: { kind: "json" } },
  });

  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved. The release hasn’t changed.");
  expect(requests[1]).toMatchObject({
    path: endpoint,
    body: {
      action: "draft",
      source: {
        kind: "structured",
        value: {
          schemaVersion: FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
          scorerRevisionIds,
          agent: { model: "gpt-5.6" },
        },
      },
    },
  });
  const start = await screen.findByRole("button", { name: "Run configuration test" });
  await waitFor(() => expect(start).toBeEnabled());
  const publishStep = within(screen.getByRole("region", { name: "Publish saved draft" }));
  expect(publishStep.queryByRole("button", { name: "Review publication" })).toBeNull();
  expect(
    publishStep.getByText("Runs in a utility sandbox. It doesn’t start a session."),
  ).toBeVisible();
  fireEvent.click(start);
  await waitFor(() => {
    expect(publishStep.getByText("Testing configuration…")).toBeVisible();
    expect(publishStep.getByRole("button", { name: "Cancel test" })).toBeEnabled();
  });
  expect(requests[2]).toMatchObject({
    body: { target: { kind: "draft", id: id(8) }, expectedDigest: "8".repeat(64) },
  });
  completeTest(id(8), "passed");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Review publication" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Review publication" }));
  const confirmation = within(
    await screen.findByRole("alertdialog", { name: "Publish this draft?" }),
  );
  expect(confirmation.getByText("8".repeat(64))).toBeVisible();
  expect(confirmation.getByText(/Existing sessions keep their pinned configuration/)).toBeVisible();
  expect(requests).toHaveLength(3);
  const publish = confirmation.getByRole("button", { name: "Publish draft" });
  expect(publish).toHaveClass("ui-button-primary");
  expect(publish).not.toHaveClass("ui-button-danger");
  fireEvent.click(publish);
  await screen.findByText("Draft published for new sessions.");
  expect(requests[3]).toEqual({
    path: `${endpoint}/settings`,
    body: { action: "publish", expectedActivationNumber: 2, draftId: id(8) },
  });
});

it("shows saved-draft validation diagnostics inside a rejected publish review", async () => {
  setup({
    rejectPublish: Response.json(
      {
        error: "The saved definition no longer validates.",
        diagnostics: [{ path: ["executionGrant"], message: "The grant is revoked." }],
      },
      { status: 422 },
    ),
  });
  const publish = await screen.findByRole("button", { name: "Review publication" });
  await waitFor(() => expect(publish).toBeEnabled());
  fireEvent.click(publish);
  const dialog = within(await screen.findByRole("alertdialog", { name: "Publish this draft?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Publish draft" }));
  expect(
    await dialog.findByRole("list", { name: "Publish validation diagnostics" }),
  ).toHaveTextContent("Execution grant: The grant is revoked.");
});

it("reveals a closed stage from a validation diagnostic without writing the draft", async () => {
  const review = { ...source.stages[0], id: id(91), name: "Review", slug: "review" };
  const { requests } = setup({
    initialDraft: document(6, "draft", { ...source, stages: [...source.stages, review] }),
    previewResponse: Response.json(
      {
        error: "The second stage needs a valid slug.",
        diagnostics: [{ path: ["stages", 1, "slug"], message: "Use a stable slug." }],
      },
      { status: 422 },
    ),
  });

  const list = await screen.findByRole("list", { name: "Stage order" });
  const stage = within(list).getByRole("listitem", { name: "2. Review" });
  const details = stage.querySelector("details");
  const slug = within(stage).getByLabelText("Stage slug");
  expect(details).not.toHaveAttribute("open");

  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  fireEvent.click(await screen.findByRole("link", { name: "Review · Stage slug" }));
  expect(details).toHaveAttribute("open");
  expect(slug).toHaveFocus();
  expect(requests.map(({ path }) => path)).toEqual([`${endpoint}/editor`]);
});

it("preserves both operators' edits when they change different fields", async () => {
  const { requests, updateDraft } = setup();
  const model = await screen.findByRole("textbox", { name: "Model" });
  fireEvent.change(model, { target: { value: "gpt-5.6" } });
  const remote = updateDraft({ operatingRulesMd: "Externally updated." });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText(/The saved draft or release changed/);
  expect(requests[0]?.body).toMatchObject({
    expectedActivationNumber: 2,
    expectedDraftId: draft.id,
  });
  expect(model).toHaveValue("gpt-5.6");
  fireEvent.click(screen.getByRole("button", { name: "Load latest for review" }));
  const review = await screen.findByRole("region", { name: "Review draft changes" });
  expect(within(review).getByText("Operating rules · The latest edit will be kept.")).toBeVisible();
  expect(
    within(review).getByText("Agent model and provider · Your edit will be applied."),
  ).toBeVisible();
  expect(within(review).getByRole("heading")).toHaveFocus();
  const apply = within(review).getByRole("button", { name: "Apply choices to editor" });
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  expect(model).toHaveValue("gpt-5.6");
  fireEvent.click(apply);
  expect(requests).toHaveLength(1);
  expect(screen.getByRole("textbox", { name: "Operating rules" })).toHaveValue(
    "Externally updated.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved. The release hasn’t changed.");
  expect(requests[1]?.body).toMatchObject({
    expectedActivationNumber: 2,
    expectedDraftId: remote.id,
    source: { value: { agent: { model: "gpt-5.6" }, operatingRulesMd: "Externally updated." } },
  });
});

it.each([
  ["Keep mine", "gpt-5.6"],
  ["Keep latest", "gpt-5.4"],
])("requires an explicit choice for a same-field conflict: %s", async (choice, modelValue) => {
  const { requests, updateDraft } = setup();
  const model = await screen.findByRole("textbox", { name: "Model" });
  fireEvent.change(model, { target: { value: "gpt-5.6" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Operating rules" }), {
    target: { value: "Local operating rules." },
  });
  const remote = updateDraft({ agent: { ...source.agent, model: "gpt-5.4" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Load latest for review" }));
  const review = within(await screen.findByRole("region", { name: "Review draft changes" }));
  const conflict = within(review.getByRole("group", { name: "Agent model and provider" }));
  expect(conflict.getByText("gpt-5.4")).toBeVisible();
  expect(conflict.getByText("gpt-5.6")).toBeVisible();
  expect(conflict.getByRole("radio", { name: "Keep latest" })).not.toBeChecked();
  expect(conflict.getByRole("radio", { name: "Keep mine" })).not.toBeChecked();
  const apply = review.getByRole("button", { name: "Apply choices to editor" });
  expect(apply).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  fireEvent.click(conflict.getByRole("radio", { name: choice }));
  fireEvent.click(apply);
  expect(requests).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved. The release hasn’t changed.");
  expect(requests[1]?.body).toMatchObject({
    expectedDraftId: remote.id,
    source: { value: { agent: { model: modelValue }, operatingRulesMd: "Local operating rules." } },
  });
});

it("does not treat invalid raw JSON as a safe replay, and checks the token again after review", async () => {
  const { requests, updateDraft } = setup();
  await screen.findByRole("textbox", { name: "Model" });
  fireEvent.click(screen.getByRole("button", { name: "JSON source" }));
  const json = screen.getByRole("textbox", { name: "Definition JSON" });
  const locallyEdited = { ...source, agent: { ...source.agent, model: "gpt-5.6" } };
  const invalid = JSON.stringify(locallyEdited).replace(
    '"model":"gpt-5.6"',
    '"model":"ignored","model":"gpt-5.6"',
  );
  fireEvent.change(json, { target: { value: invalid } });
  const remote = updateDraft({ operatingRulesMd: "First external edit." });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Load latest for review" }));
  const review = within(await screen.findByRole("region", { name: "Review draft changes" }));
  expect(review.getByText(/duplicate object key/)).toBeVisible();
  expect(review.getByRole("button", { name: "Apply choices to editor" })).toBeDisabled();
  expect(json).toHaveValue(invalid);
  fireEvent.change(json, { target: { value: JSON.stringify(locallyEdited) } });
  fireEvent.click(review.getByRole("button", { name: "Apply choices to editor" }));
  updateDraft({ operatingRulesMd: "Second external edit." }, 12);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Load latest for review" });
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  expect(requests[1]?.body).toMatchObject({ expectedDraftId: remote.id });
  fireEvent.click(screen.getByRole("button", { name: "Load latest for review" }));
  fireEvent.click(await screen.findByRole("button", { name: "Apply choices to editor" }));
  const reviewed = (json as HTMLTextAreaElement).value;
  expect(JSON.parse(reviewed)).toMatchObject({
    operatingRulesMd: "Second external edit.",
    agent: { model: "gpt-5.6" },
  });
});

it("keeps a dirty factory open until the operator discards its unsaved edits", async () => {
  navigation.search = new URLSearchParams(
    `factory=${id(9)}&restoreFrom=2&activation=1&revision=${previous.id}`,
  );
  const user = userEvent.setup();
  const { editor, renderEditor, requests } = setup({
    editorProps: {
      factorySelection: {
        selectedValue: id(9),
        resetParams: ["restoreFrom", "activation", "revision"],
        factories: [
          { id: id(9), name: "Release factory", isDefault: true, status: "active" },
          { id: id(13), name: "Support factory", isDefault: false, status: "active" },
        ],
      },
      recoveryKey: "confirmed-discard",
    },
  });
  const model = await screen.findByRole("textbox", { name: "Model" });
  const selector = screen.getByRole("combobox", { name: "Factory" });
  fireEvent.change(model, { target: { value: "gpt-5.6" } });
  async function attemptSwitch() {
    await user.click(selector);
    await user.click(await screen.findByRole("option", { name: "Support factory" }));
    return within(
      await screen.findByRole("alertdialog", { name: "Switch factories without saving?" }),
    );
  }
  const dialog = await attemptSwitch();
  expect(dialog.getByText(/Switching to Support factory/)).toBeVisible();
  expect(dialog.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  expect(navigation.push).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(selector).toHaveFocus());
  expect(model).toHaveValue("gpt-5.6");
  expect(navigation.push).not.toHaveBeenCalled();
  const reopened = await attemptSwitch();
  await user.click(reopened.getByRole("button", { name: "Discard and switch" }));
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith(`/w/acme/definition?factory=${id(13)}`, {
    scroll: false,
  });
  expect(requests).toHaveLength(0);
  editor.unmount();
  renderEditor();
  expect(await screen.findByRole("textbox", { name: "Model" })).toHaveValue(source.agent.model);
});

it("restores edits after client navigation and reviews against the newly loaded draft", async () => {
  const { editor, renderEditor, updateDraft } = setup({
    editorProps: { recoveryKey: "tab-return" },
  });
  fireEvent.change(await screen.findByRole("textbox", { name: "Model" }), {
    target: { value: "gpt-5.6" },
  });
  const leave = new Event("beforeunload", { cancelable: true });
  fireEvent(window, leave);
  expect(leave.defaultPrevented).toBe(true);
  editor.unmount();
  updateDraft({ operatingRulesMd: "Saved while away." });
  renderEditor();
  expect(await screen.findByRole("textbox", { name: "Model" })).toHaveValue("gpt-5.6");
  expect(screen.getByText("Your unsaved edits from this tab were restored.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Discard my edits" }));
  expect(screen.getByRole("textbox", { name: "Operating rules" })).toHaveValue("Saved while away.");
  const cleanLeave = new Event("beforeunload", { cancelable: true });
  fireEvent(window, cleanLeave);
  expect(cleanLeave.defaultPrevented).toBe(false);
});

it("activates an immutable selected revision using the displayed activation guard", async () => {
  const { requests } = setup();
  fireEvent.click(await screen.findByRole("button", { name: /Release #1/ }));
  const rollback = await screen.findByRole("button", { name: "Roll back to this revision" });
  await waitFor(() => expect(rollback).toBeEnabled());
  fireEvent.click(rollback);
  const confirmation = await screen.findByRole("alertdialog", {
    name: "Roll back to this revision?",
  });
  fireEvent.click(within(confirmation).getByRole("button", { name: "Roll back" }));
  await screen.findByText("Rolled back to the selected revision for new sessions.");
  expect(requests[0]).toEqual({
    path: endpoint,
    body: {
      action: "rollback",
      expectedActivationNumber: 2,
      revisionId: previous.id,
      targetActivationNumber: 1,
    },
  });
});

it.each([1, 2])(
  "checks the exact rollback occurrence (%s), not just the same revision",
  async (target) => {
    const { advanceActivation, requests } = setup({
      rollbackResponse: Response.json({ error: "Gateway lost response." }, { status: 504 }),
      activationEvidence: {
        rollbackTargetActivationNumber: target,
        routingMode: "shadow",
        canary: null,
      },
      readSelection: (query) => {
        if (target === 1 && query.has("includeActivationEvidence")) {
          advanceActivation(false, published);
        }
        return undefined;
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Release #1/ }));
    const rollback = await screen.findByRole("button", { name: "Roll back to this revision" });
    await waitFor(() => expect(rollback).toBeEnabled());
    fireEvent.click(rollback);
    const confirmation = await screen.findByRole("alertdialog", {
      name: "Roll back to this revision?",
    });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Roll back" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check change status" }));
    await screen.findByText(
      target === 1
        ? "The selected revision was restored as release #3."
        : /The exact result is still unconfirmed/i,
    );
    if (target === 1) {
      fireEvent.click(screen.getByRole("button", { name: "Reload definition" }));
      await screen.findByRole("button", { name: /Release #4, .*current/ });
    }
    expect(requests.filter(({ body }) => body.action === "rollback")).toHaveLength(1);
  },
);

it("keeps a proposal rollback link pinned when Settings loads a newer active revision", async () => {
  const { requests } = setup({
    selection: { revision: previous.id, activation: 1, restoreFrom: 2 },
    initialActivationNumber: 3,
  });
  const tests = within(await screen.findByRole("region", { name: "Revision configuration tests" }));
  expect(await screen.findByText(/rollback link is stale/i)).toBeVisible();
  expect(tests.getByRole("button", { name: "Retest configuration" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Roll back to this revision" })).toBeDisabled();
  expect(requests).toHaveLength(0);
});

it("keeps the manually selected activation when an earlier URL response arrives late", async () => {
  const linkedResponse = Promise.withResolvers<Response>();
  const linkedRequest = vi.fn();
  setup({
    selection: { revision: published.id, activation: 2 },
    readSelection(query, signal) {
      if (query.get("revisionId") !== published.id) return;
      linkedRequest(query.get("activationNumber"), signal);
      return linkedResponse.promise;
    },
  });
  const manual = await screen.findByRole("button", { name: /^Release #1,/ });
  expect(linkedRequest).toHaveBeenCalledExactlyOnceWith("2", expect.any(AbortSignal));
  fireEvent.click(manual);
  await waitFor(() => expect(manual).toHaveAttribute("aria-pressed", "true"));

  await act(async () => {
    linkedResponse.resolve(Response.json({ document: { ...published, activationNumber: 2 } }));
    await linkedResponse.promise;
  });

  expect(linkedRequest.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(manual).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: /^Release #2,/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

it("keeps a newer URL activation when an earlier manual response arrives late", async () => {
  const manualResponse = Promise.withResolvers<Response>();
  const manualRequest = vi.fn();
  const { editor, editorView } = setup({
    readSelection(query, signal) {
      if (query.get("revisionId") !== previous.id) return;
      manualRequest(query.get("activationNumber"), signal);
      return manualResponse.promise;
    },
  });
  const manual = await screen.findByRole("button", { name: /^Release #1,/ });
  fireEvent.click(manual);
  expect(manualRequest).toHaveBeenCalledExactlyOnceWith("1", expect.any(AbortSignal));
  editor.rerender(editorView({ revision: published.id, activation: 2 }));
  const linked = screen.getByRole("button", { name: /^Release #2,/ });
  await waitFor(() => expect(linked).toHaveAttribute("aria-pressed", "true"));

  await act(async () => {
    manualResponse.resolve(Response.json({ document: { ...previous, activationNumber: 1 } }));
    await manualResponse.promise;
  });
  expect(manualRequest.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(linked).toHaveAttribute("aria-pressed", "true");
  expect(manual).toHaveAttribute("aria-pressed", "false");
});

it("reports an error from the current manual activation read", async () => {
  setup({
    readSelection(query) {
      if (query.get("revisionId") !== previous.id) return;
      return Promise.resolve(Response.json({ error: "Revision unavailable." }, { status: 404 }));
    },
  });
  const manual = await screen.findByRole("button", { name: /^Release #1,/ });
  fireEvent.click(manual);
  expect(await screen.findByText("This definition record is unavailable.")).toBeVisible();
  expect(manual).toHaveAttribute("aria-pressed", "false");
});

it("shows stale qualification and disables reviewed activation despite passing smoke", async () => {
  setup({
    initialDraft: {
      ...reviewedRoutingDraft,
      routingQualification: {
        activationNumber: null,
        draftId: reviewedRoutingDraft.id,
        revisionId: null,
        definitionDigest: reviewedRoutingDraft.digest,
        status: "stale",
        reasons: ["scorer_revision_changed"],
        targets: [],
      },
    },
  });
  expect(await screen.findByText("The scoring rubric has a newer revision.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Review routing rollout" })).toBeDisabled();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Review publication" })).toBeEnabled(),
  );
});

it("identifies the exact baseline activation when only its qualification is stale", async () => {
  setup({
    initialPublished: {
      ...published,
      routingQualification: {
        activationNumber: 2,
        draftId: null,
        revisionId: published.id,
        definitionDigest: published.digest,
        status: "stale",
        reasons: [],
        targets: [],
        baseline: {
          activationNumber: 1,
          revisionId: previous.id,
          status: "stale",
          reasons: ["suite_revision_changed"],
        },
      },
    },
  });
  expect(
    await screen.findByText("Published routing needs new qualification evidence"),
  ).toBeVisible();
  expect(screen.getByText("Baseline release #1")).toBeVisible();
  expect(screen.getByText("The benchmark suite has a newer revision.")).toBeVisible();
});

it("confirms the exact reviewed draft and smoke receipt before activating routing", async () => {
  const { requests } = setup({ initialDraft: reviewedRoutingDraft });
  const activate = await screen.findByRole("button", { name: "Review routing rollout" });
  await waitFor(() => expect(activate).toBeEnabled());
  expect(screen.getByRole("button", { name: "Review publication" })).toBeEnabled();

  const rules = screen.getByRole("textbox", { name: "Operating rules" });
  fireEvent.change(rules, { target: { value: "Unsaved edit" } });
  expect(activate).toBeDisabled();
  fireEvent.change(rules, { target: { value: source.operatingRulesMd } });
  fireEvent.click(activate);
  const dialog = within(
    await screen.findByRole("alertdialog", { name: "Activate reviewed routing?" }),
  );
  expect(dialog.getByText("#2")).toBeVisible();
  expect(dialog.getByText(reviewedRoutingDraft.digest)).toBeVisible();
  expect(dialog.getByText("Planning · 90% passed · 12 resolved trials")).toBeVisible();
  expect(dialog.getByRole("link", { name: /Exact comparison/ })).toHaveAttribute(
    "href",
    expect.stringContaining(`#frontier-configuration-${"a".repeat(64)}`),
  );
  expect(dialog.getByRole("link", { name: /Passing configuration test/ })).toHaveAttribute(
    "href",
    `/w/acme/definition?draft=${reviewedRoutingDraft.id}&test=${id(41)}#candidate-tests`,
  );
  expect(requests).toHaveLength(0);
  const confirm = dialog.getByRole("button", { name: "Activate routing for new sessions" });
  expect(confirm).toHaveClass("ui-button-primary");
  expect(confirm).not.toHaveClass("ui-button-danger");
  fireEvent.click(confirm);
  await screen.findByText("Reviewed routing activated for new sessions.");
  expect(screen.getByText("Routing active for new sessions")).toBeVisible();
  expect(requests).toEqual([
    {
      path: endpoint,
      body: {
        action: "activate-routing",
        expectedActivationNumber: 2,
        draftId: reviewedRoutingDraft.id,
      },
    },
  ]);
});

it("requires retained benchmark evidence even when a routing draft has a passing smoke test", async () => {
  setup({ initialDraft: routingPolicyDraft });
  expect(await screen.findByRole("button", { name: "Review routing rollout" })).toBeDisabled();
  expect(
    screen.getByText("Apply a qualified benchmark finding before activating routing."),
  ).toBeVisible();
});

it("enrolls the exact reviewed class at the confirmed share and links to its outcomes", async () => {
  const { requests } = setup({ initialDraft: reviewedRoutingDraft });
  const activate = await screen.findByRole("button", { name: "Review routing rollout" });
  await waitFor(() => expect(activate).toBeEnabled());
  fireEvent.click(activate);
  const dialog = within(
    await screen.findByRole("alertdialog", { name: "Activate reviewed routing?" }),
  );
  expect(dialog.getByRole("radio", { name: "All new sessions" })).toBeChecked();
  fireEvent.click(dialog.getByRole("radio", { name: "Canary rollout" }));
  const confirm = dialog.getByRole("button", { name: "Start routing canary" });
  expect(confirm).toHaveClass("ui-button-primary");
  expect(confirm).not.toHaveClass("ui-button-danger");
  expect(confirm).toBeDisabled();

  const taskClass = dialog.getByRole("combobox", { name: "Canary task class" });
  fireEvent.click(taskClass);
  const taskClassList = within(dialog.getByRole("listbox", { name: "Canary task class" }));
  expect(taskClassList.getAllByRole("option")).toHaveLength(2);
  const planningOption = taskClassList.getByRole("option", { name: "Planning (plan)" });
  expect(planningOption).toHaveAttribute("data-value", id(70));
  fireEvent.click(planningOption);
  const share = dialog.getByRole("spinbutton", { name: "New routing share (%)" });
  fireEvent.change(share, { target: { value: "100" } });
  expect(confirm).toBeDisabled();
  fireEvent.change(share, { target: { value: "0.001" } });
  expect(confirm).toBeDisabled();
  fireEvent.change(share, { target: { value: "12.75" } });
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);

  await screen.findByText("Routing canary started for new sessions.");
  expect(screen.getByText("Canary active · plan · 12.75% candidate share")).toBeVisible();
  expect(screen.getByRole("link", { name: "View canary outcomes" })).toHaveAttribute(
    "href",
    `/w/acme/analytics?factory=${id(9)}&routingCanary=${id(83)}#routing-canary`,
  );
  expect(requests).toEqual([
    {
      path: endpoint,
      body: {
        action: "activate-routing",
        expectedActivationNumber: 2,
        draftId: reviewedRoutingDraft.id,
        canary: { taskClassId: id(70), candidateBps: 1275 },
      },
    },
  ]);
});

it("keeps canary rollout unavailable when the reviewed class is a later stage", async () => {
  const initialDraft = {
    ...document(6, "draft", {
      ...reviewedRoutingDraft.source,
      stages: [
        { ...source.stages[0], id: id(84), slug: "intake", name: "Intake" },
        ...reviewedRoutingDraft.source.stages,
      ],
    }),
    routingDraftReceipts: reviewedRoutingDraft.routingDraftReceipts,
  };
  setup({ initialDraft });
  const activate = await screen.findByRole("button", { name: "Review routing rollout" });
  await waitFor(() => expect(activate).toBeEnabled());
  fireEvent.click(activate);
  const dialog = within(
    await screen.findByRole("alertdialog", { name: "Activate reviewed routing?" }),
  );
  expect(dialog.getByRole("radio", { name: "Canary rollout" })).toBeDisabled();
  expect(
    dialog.getByText(
      "A canary requires a compatible baseline and retained evidence for the first stage’s routing rule.",
    ),
  ).toBeVisible();
  expect(dialog.getByRole("button", { name: "Activate routing for new sessions" })).toBeEnabled();
});

it("offers a canary for a later stage's rule under per-stage routing and names the stage", async () => {
  const stageSource = {
    ...reviewedRoutingDraft.source,
    modelRouting: modelRoutingPolicySchema.parse({
      ...reviewedRoutingDraft.source.modelRouting,
      version: 2,
    }),
    stages: [
      { ...source.stages[0], id: id(84), slug: "intake", name: "Intake" },
      ...reviewedRoutingDraft.source.stages,
    ],
  };
  const initialDraft = {
    ...document(6, "draft", stageSource),
    routingDraftReceipts: [{ ...planningEvidence, evidenceStageSlug: "plan" }],
  };
  setup({ initialDraft });
  const activate = await screen.findByRole("button", { name: "Review routing rollout" });
  await waitFor(() => expect(activate).toBeEnabled());
  fireEvent.click(activate);
  const dialog = within(
    await screen.findByRole("alertdialog", { name: "Activate reviewed routing?" }),
  );
  expect(
    dialog.getByText(/New sessions will route each stage by the rule for the class with its slug/),
  ).toBeVisible();
  expect(dialog.getByText("Trials from the plan stage only")).toBeVisible();
  fireEvent.click(dialog.getByRole("radio", { name: "Canary rollout" }));
  fireEvent.click(dialog.getByRole("combobox", { name: "Canary stage" }));
  fireEvent.click(
    within(dialog.getByRole("listbox", { name: "Canary stage" })).getByRole("option", {
      name: "Plan stage · rule for class plan",
    }),
  );
  expect(
    dialog.getByText(/The candidate share applies only to the Plan stage of new sessions/),
  ).toBeVisible();
});

it("shows every rule's receipt and offers each reviewed stage for a canary", async () => {
  const buildConfiguration = {
    ...planningEvidenceRule().configuration,
    definitionRevisionId: id(86),
    qualificationId: id(87),
  };
  const policy = modelRoutingPolicySchema.parse({
    version: 2,
    taskClasses: [
      { id: id(70), slug: "plan", name: "Planning" },
      { id: id(88), slug: "build", name: "Building" },
    ],
    rules: [
      planningEvidenceRule(),
      {
        ...planningEvidenceRule(),
        id: id(89),
        taskClassId: id(88),
        configuration: buildConfiguration,
      },
    ],
    onUnmatched: { kind: "escalate" },
  });
  const stageSource = {
    ...reviewedRoutingDraft.source,
    modelRouting: policy,
    stages: [
      ...reviewedRoutingDraft.source.stages,
      { ...source.stages[0], id: id(85), slug: "build", name: "Build" },
    ],
  };
  const buildEvidence: RoutingDraftEvidence = {
    ...planningEvidence,
    candidateKey: "d".repeat(64),
    taskClassName: "Building",
    ruleId: id(89),
    qualityPassRateBps: 10_000,
    evidenceStageSlug: "build",
  };
  setup({
    initialDraft: {
      ...document(6, "draft", stageSource),
      routingDraftReceipts: [{ ...planningEvidence, evidenceStageSlug: "plan" }, buildEvidence],
    },
  });
  expect(await screen.findByRole("heading", { name: "Routing draft evidence" })).toBeVisible();
  expect(screen.getByRole("region", { name: "Planning evidence" })).toBeVisible();
  expect(screen.getByRole("region", { name: "Building evidence" })).toBeVisible();

  const activate = await screen.findByRole("button", { name: "Review routing rollout" });
  await waitFor(() => expect(activate).toBeEnabled());
  fireEvent.click(activate);
  const dialog = within(
    await screen.findByRole("alertdialog", { name: "Activate reviewed routing?" }),
  );
  expect(dialog.getByText("Planning · 90% passed · 12 resolved trials")).toBeVisible();
  expect(dialog.getByText("Building · 100% passed · 12 resolved trials")).toBeVisible();
  expect(dialog.getByText("Trials from the plan stage only")).toBeVisible();
  expect(dialog.getByText("Trials from the build stage only")).toBeVisible();
  expect(dialog.getByRole("link", { name: /Exact comparison for Building/ })).toHaveAttribute(
    "href",
    expect.stringContaining(`#frontier-configuration-${"d".repeat(64)}`),
  );

  fireEvent.click(dialog.getByRole("radio", { name: "Canary rollout" }));
  fireEvent.click(dialog.getByRole("combobox", { name: "Canary stage" }));
  const options = within(dialog.getByRole("listbox", { name: "Canary stage" }));
  expect(options.getByRole("option", { name: "Plan stage · rule for class plan" })).toBeVisible();
  expect(
    options.getByRole("option", { name: "Build stage · rule for class build" }),
  ).toHaveAttribute("data-value", id(88));
});

it("blocks another activation from a stale routing review", async () => {
  const { advanceActivation, requests } = setup({ initialDraft: reviewedRoutingDraft });
  const activate = await screen.findByRole("button", { name: "Review routing rollout" });
  await waitFor(() => expect(activate).toBeEnabled());
  fireEvent.click(activate);
  const dialog = within(
    await screen.findByRole("alertdialog", { name: "Activate reviewed routing?" }),
  );
  advanceActivation(false);
  const confirm = dialog.getByRole("button", { name: "Activate routing for new sessions" });
  fireEvent.click(confirm);
  expect(await dialog.findByRole("alert")).toHaveTextContent("The saved draft or release changed.");
  expect(confirm).toBeDisabled();
  expect(requests).toHaveLength(1);
});

it("explains a newer activation and preserves unsaved input when the reviewer reloads", async () => {
  const { advanceActivation, requests } = setup();
  fireEvent.click(await screen.findByRole("button", { name: /Release #1/ }));
  const publishStep = within(screen.getByRole("region", { name: "Publish saved draft" }));
  const revisionTests = within(
    await screen.findByRole("region", { name: "Revision configuration tests" }),
  );
  const publish = screen.getByRole("button", { name: "Review publication" });
  const rollback = screen.getByRole("button", { name: "Roll back to this revision" });
  const revisionRetest = await revisionTests.findByRole("button", { name: "Retest configuration" });
  await waitFor(() => {
    expect(revisionRetest).toBeEnabled();
    expect(publish).toBeEnabled();
    expect(rollback).toBeEnabled();
  });

  advanceActivation();

  const reloadHint = /active factory revision changed.*reload the definition/i;
  expect(await publishStep.findByText(reloadHint)).toBeVisible();
  expect(publishStep.getByText("Can’t publish yet")).toBeVisible();
  expect(await revisionTests.findByText(reloadHint)).toBeVisible();
  expect(publishStep.queryByRole("button", { name: /configuration test/i })).toBeNull();
  expect(revisionRetest).toBeDisabled();
  expect(publish).toBeDisabled();
  expect(rollback).toBeDisabled();

  const model = screen.getByRole("textbox", { name: "Model" });
  fireEvent.change(model, { target: { value: "gpt-5.6" } });
  fireEvent.click(screen.getByRole("button", { name: "Reload definition" }));
  expect(await screen.findByRole("button", { name: "Apply choices to editor" })).toBeVisible();
  expect(model).toHaveValue("gpt-5.6");
  expect(requests).toHaveLength(0);
});

it("checks a selected revision's provider beside its history, leaving the saved draft's check in Test", async () => {
  const { updateReadyProviders } = setup();
  const draftCheck = () =>
    within(screen.getByRole("region", { name: "Test" })).getByRole("button", {
      name: "Run sandbox check",
    });
  await screen.findByRole("button", { name: "Run sandbox check" });
  await waitFor(() => expect(draftCheck()).toBeEnabled());

  fireEvent.click(screen.getByRole("button", { name: /Release #1/ }));
  const history = within(window.document.getElementById("revision-history")!);
  const revisionCheck = () => history.getByRole("button", { name: "Run sandbox check" });
  expect(
    await history.findByText("Connect a sandbox provider before running a capability check."),
  ).toBeVisible();
  expect(revisionCheck()).toBeDisabled();
  expect(window.document.getElementById("selected-revision-capability-check")).toContainElement(
    revisionCheck(),
  );
  await waitFor(() => expect(draftCheck()).toBeEnabled());
  expect(window.document.getElementById("capability-check")).toContainElement(draftCheck());

  updateReadyProviders(["vercel", "e2b"]);
  fireEvent.click(screen.getByRole("button", { name: "Reload definition" }));
  await waitFor(() => expect(revisionCheck()).toBeEnabled());
});

it("loads the saved draft's execution profile in Test and a selected revision's beside its history", async () => {
  const { executionProfileReads } = setup();
  const heading = await within(await screen.findByRole("region", { name: "Test" })).findByRole(
    "heading",
    { name: "Execution profile for this draft" },
  );
  const section = heading.closest("section");
  if (!section) throw new Error("Execution profile section is missing.");
  const profile = within(section);
  expect(await profile.findByText("Vercel Sandbox", { exact: true })).toBeVisible();
  expect(profile.getByText("Not checked")).toBeVisible();
  expect(profile.getByRole("link", { name: "Run sandbox check" })).toHaveAttribute(
    "href",
    "#capability-check",
  );
  expect(section).toHaveAttribute("id", "execution-profile");
  expect(executionProfileReads).toEqual([`${endpoint}/execution-profile?draftId=${draft.id}`]);

  fireEvent.click(screen.getByRole("button", { name: /Release #1/ }));
  const revisionHeading = await within(
    window.document.getElementById("revision-history")!,
  ).findByRole("heading", { name: "Execution profile for this revision" });
  const revisionSection = revisionHeading.closest("section");
  if (!revisionSection) throw new Error("Selected revision's execution profile is missing.");
  expect(await within(revisionSection).findByText("E2B", { exact: true })).toBeVisible();
  // Links to #execution-profile follow the selection; the draft's panel stays on the draft.
  expect(revisionSection).toHaveAttribute("id", "execution-profile");
  expect(section).toHaveAttribute("id", "release-execution-profile");
  expect(profile.getByText("Vercel Sandbox", { exact: true })).toBeVisible();
  expect(executionProfileReads).toContain(
    `${endpoint}/execution-profile?revisionId=${previous.id}`,
  );

  fireEvent.click(screen.getByRole("button", { name: "Reload definition" }));
  await waitFor(() =>
    expect(executionProfileReads.filter((url) => url.endsWith(previous.id))).toHaveLength(2),
  );
});

it("checks the selected writable repository and excludes read-only context", async () => {
  const { capabilityReads, requests } = setup({
    initialDraft: document(6, "draft", {
      ...source,
      writableRepositories: [id(12)],
      readContextRepositories: [id(13)],
    }),
    repositories: [
      { id: id(3), fullName: "acme/project", isArchived: false },
      { id: id(12), fullName: "acme/worker", isArchived: false },
      { id: id(13), fullName: "acme/engineering-docs", isArchived: false },
    ],
  });

  const selection = await screen.findByRole("combobox", { name: "Repository" });
  expect(selection).toHaveTextContent("acme/project");
  fireEvent.click(selection);
  expect(screen.queryByRole("option", { name: "acme/engineering-docs" })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "acme/worker" }));
  expect(selection).toHaveTextContent("acme/worker");
  const run = screen.getByRole("button", { name: "Run sandbox check" });
  await waitFor(() => expect(run).toBeEnabled());
  expect(capabilityReads).toContain(
    `${endpoint}/capability-check?draftId=${draft.id}&repositoryId=${id(12)}`,
  );
  fireEvent.click(run);
  await screen.findByText("Sandbox check passed.");
  expect(requests).toContainEqual({
    path: `${endpoint}/capability-check`,
    body: { target: { kind: "draft", id: draft.id }, repositoryId: id(12) },
  });
});

it("waits for the exact linked revision and marks a replaced connection's receipt stale", async () => {
  const response = Promise.withResolvers<Response>();
  const repositoryId = id(3);
  const { capabilityReads, requests } = setup({
    selection: { revision: published.id, capabilityRepository: repositoryId },
    readSelection: () => response.promise,
    readCapability: () =>
      Response.json({
        check: {
          id: id(41),
          checkedAt: createdAt,
          capabilities: {},
          githubRepositoryId: repositoryId,
          sandboxProvider: "vercel",
          sandboxConnectionRevision: "vercel-previous",
          status: "success",
        },
      }),
  });
  await screen.findByText("Loading the linked factory definition…");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Reload definition" })).toBeEnabled(),
  );
  expect(capabilityReads).toEqual([]);
  expect(screen.queryByRole("button", { name: "Run sandbox check" })).toBeNull();
  response.resolve(Response.json({ document: published }));
  await screen.findByText("This result doesn’t verify the selected setup.");
  expect(capabilityReads).toEqual([
    `${endpoint}/capability-check?revisionId=${published.id}&repositoryId=${repositoryId}`,
  ]);
  expect(requests).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Run sandbox check" }));
  await screen.findByText("Sandbox check passed.");
  expect(screen.queryByText("This result doesn’t verify the selected setup.")).toBeNull();
  expect(requests).toContainEqual({
    path: `${endpoint}/capability-check`,
    body: { target: { kind: "revision", id: published.id }, repositoryId },
  });
});

it("does not read or probe a linked repository outside the candidate's writers", async () => {
  const repositoryId = id(12);
  const { capabilityReads, requests } = setup({
    selection: { draft: draft.id, capabilityRepository: repositoryId },
    repositories: [
      { id: id(3), fullName: "acme/project", isArchived: false },
      { id: repositoryId, fullName: "acme/not-a-writer", isArchived: false },
    ],
  });
  await screen.findByText(
    "This writer repository is unavailable for the selected factory definition.",
  );
  expect(screen.getByRole("button", { name: "Run sandbox check" })).toBeDisabled();
  expect(capabilityReads).toEqual([]);
  expect(requests).toEqual([]);
});

it("retries an unavailable exact capability target without falling back to the current draft", async () => {
  let unavailable = true;
  const repositoryId = id(3);
  const { capabilityReads } = setup({
    selection: { revision: published.id, capabilityRepository: repositoryId },
    readSelection: () =>
      unavailable ? Promise.resolve(Response.json({}, { status: 404 })) : undefined,
  });
  await screen.findByText(/The linked factory definition is unavailable/);
  expect(capabilityReads).toEqual([]);
  expect(screen.queryByRole("button", { name: "Run sandbox check" })).toBeNull();

  unavailable = false;
  fireEvent.click(screen.getByRole("button", { name: "Reload definition" }));
  const run = await screen.findByRole("button", { name: "Run sandbox check" });
  await waitFor(() => expect(run).toBeEnabled());
  expect(capabilityReads).toEqual([
    `${endpoint}/capability-check?revisionId=${published.id}&repositoryId=${repositoryId}`,
  ]);
});

it("does not offer tests or publication when the linked draft's activation is stale", async () => {
  const { reads, requests } = setup({ selection: { draft: draft.id, reviewActivation: 1 } });
  await screen.findByText(/The linked draft is no longer current for this release/);
  expect(screen.queryByRole("button", { name: "Run configuration test" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Review publication" })).toBeNull();
  expect(reads.filter((read) => read.includes("candidate-tests"))).toEqual([]);
  expect(requests).toEqual([]);
});

it("defers exact receipt evidence and retains a failed attempt when a retest completes", async () => {
  const { reads, requests, completeTest } = setup({ initialDraftPasses: false });
  const start = await screen.findByRole("button", { name: "Run configuration test" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  fireEvent.click(start);
  await screen.findByRole("button", { name: "Cancel test" });
  expect(requests).toHaveLength(1);
  expect(reads.every((url) => url.includes("/candidate-tests?"))).toBe(true);
  completeTest(draft.id, "failed");
  const publishStep = within(screen.getByRole("region", { name: "Publish saved draft" }));
  const retest = await publishStep.findByRole("button", { name: "Retest configuration" });
  expect(publishStep.getByText("Configuration test didn’t pass")).toBeVisible();
  expect(publishStep.getByText(/The last configuration test failed\./)).toBeVisible();
  expect(publishStep.queryByRole("button", { name: "Review publication" })).toBeNull();
  const history = screen.getByText("Configuration test history").closest("details")!;
  expect(history.open).toBe(false);
  fireEvent.click(publishStep.getByRole("button", { name: "View evidence" }));
  expect(history.open).toBe(true);
  expect(await screen.findByRole("button", { name: /Hide evidence for test/ })).toBeInTheDocument();
  fireEvent.click(retest);
  await screen.findByRole("button", { name: "Cancel test" });
  completeTest(draft.id, "passed");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Review publication" })).toBeEnabled(),
  );
  expect(screen.getAllByRole("button", { name: /(View|Hide) evidence for test/ })).toHaveLength(2);
  // Only the failed receipt opened from Publish has loaded its evidence.
  expect(new Set(reads.filter((url) => !url.includes("/candidate-tests?")))).toEqual(
    new Set([
      `${endpoint}/candidate-tests/${id(50)}?targetKind=draft&targetId=${draft.id}&digest=${draft.digest}`,
    ]),
  );
  fireEvent.click(screen.getAllByRole("button", { name: /View evidence for test/ })[0]);
  expect(await screen.findByText("b".repeat(64))).toBeVisible();
  expect(reads).toContain(
    `${endpoint}/candidate-tests/${id(51)}?targetKind=draft&targetId=${draft.id}&digest=${draft.digest}`,
  );
});

it("opens a permalink at a specific saved test receipt and scrolls to it after loading", async () => {
  const originalUrl = window.location.href;
  const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  const scrollIntoView = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  window.history.replaceState(null, "", "#candidate-tests");
  try {
    const { reads } = setup({ selection: { draft: draft.id, test: id(41) } });
    expect(await screen.findByText("b".repeat(64))).toBeVisible();
    expect(reads).toContain(
      `${endpoint}/candidate-tests/${id(41)}?targetKind=draft&targetId=${draft.id}&digest=${draft.digest}`,
    );
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "start" });
    expect(scrollIntoView.mock.instances[0]).toBe(
      window.document.getElementById("candidate-tests"),
    );
  } finally {
    window.history.replaceState(null, "", originalUrl);
    if (originalScroll) {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScroll);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  }
});

it("suggests deduped task class and stage slugs without submitting on selection", async () => {
  const user = userEvent.setup();
  const { requests } = setup({
    initialDraft: document(6, "draft", {
      ...routingPolicyDraft.source,
      modelRouting: modelRoutingPolicySchema.parse({
        ...routingPolicyDraft.source.modelRouting,
        taskClasses: [
          { id: id(82), slug: "delivery", name: "Delivery" },
          { id: id(70), slug: "plan", name: "Planning" },
        ],
      }),
      stages: [...source.stages, { ...source.stages[0], id: id(8), slug: "build", name: "Build" }],
    }),
  });
  const panel = within(await screen.findByRole("region", { name: "Routing preview" }));
  const input = panel.getByRole("combobox", { name: "Task class slug" });
  expect(input).toHaveValue("plan");
  fireEvent.click(panel.getByRole("button", { name: "Preview routing" }));
  expect(await panel.findByRole("heading", { name: "No routing policy" })).toBeVisible();

  await user.click(input);
  const list = within(screen.getByRole("listbox", { name: "Task class suggestions" }));
  expect(list.getAllByRole("option").map(({ textContent }) => textContent)).toEqual([
    "delivery",
    "plan",
    "build",
  ]);
  expect(list.getByRole("option", { name: "plan", selected: true })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox", { name: "Task class suggestions" })).not.toBeInTheDocument();
  expect(input).toHaveFocus();

  await user.keyboard("{ArrowDown}{Enter}");
  expect(input).toHaveValue("delivery");
  expect(input).toHaveFocus();
  expect(panel.queryByRole("heading", { name: "No routing policy" })).not.toBeInTheDocument();

  await user.clear(input);
  await user.type(input, "UI");
  const filtered = within(screen.getByRole("listbox", { name: "Task class suggestions" }));
  expect(filtered.getAllByRole("option")).toEqual([
    filtered.getByRole("option", { name: "build" }),
  ]);
  await user.click(filtered.getByRole("option", { name: "build" }));
  expect(input).toHaveValue("build");
  expect(input).toHaveFocus();
  expect(requests.filter(({ path }) => path === `${endpoint}/routing-preview`)).toHaveLength(1);
});

it("previews the current saved draft for configured and unmatched slugs", async () => {
  const user = userEvent.setup();
  const { requests } = setup({
    initialDraft: routingPolicyDraft,
    routingPreview: ({ taskClassSlug }) =>
      Response.json({
        draftId: draft.id,
        draftDigest: draft.digest,
        decision: {
          version: 1,
          taskClassSlug,
          initialReason: null,
          ...(taskClassSlug === "plan"
            ? {
                disposition: "selected",
                source: "primary",
                reason: "qualified",
                taskClassId: id(70),
                ruleId: id(71),
                configuration: {
                  agentId: id(72),
                  definitionRevisionId: id(73),
                  experimentId: id(74),
                  qualificationId: id(75),
                  modelKey: "openai/gpt-5.5",
                  harness: "codex",
                  workerRuntime: "workerd",
                },
                benchmarkCandidateKey: "a".repeat(64),
              }
            : {
                disposition: "escalated",
                source: null,
                reason: "unmatched_class",
                taskClassId: null,
                ruleId: null,
                configuration: null,
                benchmarkCandidateKey: null,
              }),
        },
      }),
  });
  const panel = within(await screen.findByRole("region", { name: "Routing preview" }));
  const input = panel.getByRole("combobox", { name: "Task class slug" });
  const preview = panel.getByRole("button", { name: "Preview routing" });
  expect(input).toHaveValue("plan");
  expect(input).toBeRequired();
  expect(input).toHaveAttribute("maxlength", "64");

  fireEvent.click(preview);
  expect(input).toBeDisabled();
  expect(preview).toBeDisabled();
  expect(
    await panel.findByRole("heading", { name: "Primary configuration selected" }),
  ).toBeVisible();
  expect(panel.getByText("openai/gpt-5.5")).toBeVisible();
  expect(requests).toContainEqual({
    path: endpoint + "/routing-preview",
    body: { expectedActivationNumber: 2, draftId: draft.id, taskClassSlug: "plan" },
  });

  await user.clear(input);
  await user.type(input, " unmatched ");
  expect(panel.queryByRole("heading", { name: "Primary configuration selected" })).toBeNull();
  expect(screen.queryByRole("listbox", { name: "Task class suggestions" })).not.toBeInTheDocument();
  await user.keyboard("{Enter}");
  expect(await panel.findByRole("heading", { name: "Escalated" })).toBeVisible();
  expect(panel.getByText("No task class matches this slug.")).toBeVisible();
  expect(requests).toContainEqual({
    path: endpoint + "/routing-preview",
    body: { expectedActivationNumber: 2, draftId: draft.id, taskClassSlug: "unmatched" },
  });

  fireEvent.change(screen.getByRole("textbox", { name: "Operating rules" }), {
    target: { value: "Unsaved draft edit" },
  });
  expect(input).toBeDisabled();
  expect(preview).toBeDisabled();
  expect(panel.getByText("Save draft changes before previewing routing.")).toBeVisible();
  expect(panel.queryByRole("heading", { name: "Escalated" })).toBeNull();
});

it("discards a routing preview response for a different draft digest", async () => {
  setup({
    routingPreview: () =>
      Response.json({ draftId: draft.id, draftDigest: "a".repeat(64), decision: null }),
  });
  const panel = within(await screen.findByRole("region", { name: "Routing preview" }));
  fireEvent.click(panel.getByRole("button", { name: "Preview routing" }));
  expect(await panel.findByRole("alert")).toHaveTextContent(
    "The draft or active definition changed. Reload the definition and preview again.",
  );
});

it.each([
  [403, "Workspace admin access is required to preview routing."],
  [409, "The draft or active definition changed. Reload the definition and preview again."],
])("shows an actionable routing preview error for status %s", async (status, message) => {
  setup({ routingPreview: () => Response.json({ error: "Unavailable." }, { status }) });
  const panel = within(await screen.findByRole("region", { name: "Routing preview" }));
  fireEvent.click(panel.getByRole("button", { name: "Preview routing" }));
  expect(await panel.findByRole("alert")).toHaveTextContent(message);
});

const outlineTargets = () =>
  within(screen.getByRole("navigation", { name: "On this page" }))
    .getAllByRole("link")
    .map((link) => link.getAttribute("href"));

it("reads top to bottom in working order, with the checks beside the tests they gate", async () => {
  setup();
  expect(await screen.findByRole("button", { name: "Add stage" })).toBeVisible();
  expect(screen.queryByText("Runtime and advanced settings")).not.toBeInTheDocument();

  const targets = outlineTargets();
  expect(targets).toEqual([
    "#definition-section-stages",
    "#definition-section-repositories",
    "#definition-section-runtime",
    "#definition-section-agent",
    "#definition-section-tools",
    "#definition-section-policies",
    "#definition-section-routing",
    "#definition-section-review",
    "#definition-section-test",
    "#definition-section-publish",
    "#revision-history",
  ]);
  const sections = targets.map((target) => window.document.getElementById(target!.slice(1)));
  for (const [index, section] of sections.entries()) {
    expect(section).toBeInTheDocument();
    const next = sections[index + 1];
    if (next) {
      expect(
        section!.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  }

  const runtime = within(screen.getByRole("region", { name: "Runtime" }));
  expect(runtime.queryByRole("heading", { name: "Sandbox check" })).not.toBeInTheDocument();
  expect(runtime.getByRole("link", { name: "Go to Test" })).toHaveAttribute(
    "href",
    "#capability-check",
  );
  const tools = within(screen.getByRole("region", { name: "Tools & access" }));
  expect(tools.getByRole("heading", { name: "MCP tool manifest" })).toBeVisible();
  expect(tools.queryByRole("heading", { name: /Execution profile/ })).not.toBeInTheDocument();
  const test = within(screen.getByRole("region", { name: "Test" }));
  const checks = [
    await test.findByRole("heading", { name: "Execution profile for this draft" }),
    test.getByRole("heading", { name: "Sandbox check" }),
  ];
  expect(test.queryByRole("heading", { name: "Draft configuration tests" })).toBeNull();
  expect(test.queryByRole("button", { name: /configuration test/i })).toBeNull();
  expect(
    test.getByText("Publishing needs a current sandbox check for the saved draft."),
  ).toBeVisible();
  for (const [index, check] of checks.entries()) {
    const next = checks[index + 1];
    if (next) {
      expect(check.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  }
  expect(window.document.getElementById("capability-check")).toContainElement(checks[1]);
  expect(
    within(screen.getByRole("region", { name: "Model routing" })).getByRole("region", {
      name: "Routing preview",
    }),
  ).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Review changes" })).getByText(
      "These definitions have matching settings.",
    ),
  ).toBeVisible();
  const publish = within(screen.getByRole("region", { name: "Publish" }));
  expect(publish.getByRole("button", { name: "Review publication" })).toBeVisible();
  expect(publish.getByText("Configuration test history")).toBeVisible();
  expect(window.document.getElementById("saved-draft-tests")).toContainElement(
    publish.getByRole("region", { name: "Configuration test history" }),
  );
});

it("groups the page body like the outline and numbers the release steps on their own", async () => {
  setup();
  await screen.findByRole("button", { name: "Add stage" });
  const stepNumbers = (group: string) =>
    within(screen.getByRole("list", { name: group }))
      .getAllByRole("link")
      .map((link) => link.querySelector("[aria-hidden]")?.textContent);
  expect(stepNumbers("Configure")).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  expect(stepNumbers("Release")).toEqual(["1", "2", "3"]);

  const configure = screen.getByText("Edits stay in your working copy until you save a draft.");
  const release = screen.getByText(/replaces release #\d+ when published/);
  expect(release).toHaveTextContent(`Saved draft ${draft.digest.slice(0, 12)}`);
  const stages = window.document.getElementById("definition-section-stages")!;
  const routing = window.document.getElementById("definition-section-routing")!;
  const review = window.document.getElementById("definition-section-review")!;
  const follows = (first: Node, second: Node) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(follows(configure, stages)).toBe(true);
  expect(follows(routing, release)).toBe(true);
  expect(follows(release, review)).toBe(true);
});

it("shows the saved draft's test and publish state in the page outline", async () => {
  setup();
  await screen.findByRole("button", { name: "Add stage" });
  const outline = within(screen.getByRole("navigation", { name: "On this page" }));
  expect(await outline.findByRole("link", { name: "Test Not passed" })).toBeVisible();
  expect(await outline.findByRole("link", { name: "Publish Ready" })).toBeVisible();

  const run = screen.getByRole("button", { name: "Run sandbox check" });
  await waitFor(() => expect(run).toBeEnabled());
  fireEvent.click(run);
  expect(await outline.findByRole("link", { name: "Test Passed" })).toBeVisible();

  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gpt-next" } });
  expect(outline.getByRole("link", { name: "Publish Blocked" })).toBeVisible();
});

it("marks an untested saved draft in the page outline", async () => {
  setup({ initialDraftPasses: false });
  await screen.findByRole("button", { name: "Add stage" });
  const outline = within(screen.getByRole("navigation", { name: "On this page" }));
  expect(await outline.findByRole("link", { name: "Publish Needs test" })).toBeVisible();
  expect(outline.getByRole("link", { name: "Test Not passed" })).toBeVisible();
});

it("says why Publish is blocked when the sandbox check is missing, without offering a test", async () => {
  setup({
    initialDraftPasses: false,
    eligibilityBlocker: {
      reason: "A current capability check is required for this repository, sandbox, and agent.",
      blocker: "prerequisite",
      canTest: false,
    },
  });
  await screen.findByRole("button", { name: "Add stage" });
  const outline = within(screen.getByRole("navigation", { name: "On this page" }));
  expect(await outline.findByRole("link", { name: "Publish Blocked" })).toBeVisible();
  const publishStep = within(screen.getByRole("region", { name: "Publish saved draft" }));
  expect(publishStep.getByText("Can’t publish yet")).toBeVisible();
  expect(
    publishStep.getByText(/A current capability check is required for this repository/),
  ).toBeVisible();
  expect(publishStep.getByRole("link", { name: "Go to sandbox check" })).toHaveAttribute(
    "href",
    "#capability-check",
  );
  expect(publishStep.getByRole("button", { name: "Review publication" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /(Run|Retest) configuration/ })).toBeNull();
});

it("reports the saved draft's sandbox check in Runtime", async () => {
  setup();
  const runtime = within(await screen.findByRole("region", { name: "Runtime" }));
  expect(await runtime.findByText("Not passed")).toBeVisible();
  expect(runtime.getByText(/Sandbox check for the saved draft/)).toBeVisible();

  const run = screen.getByRole("button", { name: "Run sandbox check" });
  await waitFor(() => expect(run).toBeEnabled());
  fireEvent.click(run);
  expect(await runtime.findByText("Passed")).toBeVisible();
});

it("flags edited sections and validation issues in the page outline", async () => {
  setup({
    previewResponse: Response.json(
      {
        error: "Correct the definition.",
        diagnostics: [{ path: ["agent", "model"], message: "Choose a supported model." }],
      },
      { status: 422 },
    ),
  });
  await screen.findByRole("button", { name: "Add stage" });
  const outline = within(screen.getByRole("navigation", { name: "On this page" }));
  expect(outline.getByRole("link", { name: "Runtime" })).toBeVisible();

  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gpt-next" } });
  expect(outline.getByRole("link", { name: "Runtime Edited" })).toBeVisible();
  expect(outline.getByRole("link", { name: "Stages" })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  expect(await outline.findByRole("link", { name: "Runtime 1 issue" })).toBeVisible();
  expect(
    within(screen.getByRole("list", { name: "Validation diagnostics" })).getByRole("link", {
      name: "Model",
    }),
  ).toHaveAttribute("href", "#definition-field-agent-model");
});

it("keeps the resolved panels and release steps in JSON source", async () => {
  setup();
  await screen.findByRole("button", { name: "Add stage" });
  fireEvent.click(screen.getByRole("button", { name: "JSON source" }));
  expect(await screen.findByLabelText("Definition JSON")).toBeVisible();

  expect(outlineTargets()).toEqual([
    "#definition-section-source",
    "#definition-section-resolved",
    "#definition-section-review",
    "#definition-section-test",
    "#definition-section-publish",
    "#revision-history",
  ]);
  const resolved = within(screen.getByRole("region", { name: "Resolved definition" }));
  expect(resolved.queryByRole("heading", { name: "Sandbox check" })).not.toBeInTheDocument();
  expect(
    within(screen.getByRole("region", { name: "Test" })).getByRole("heading", {
      name: "Sandbox check",
    }),
  ).toBeVisible();
  expect(resolved.getByRole("heading", { name: "MCP tool manifest" })).toBeVisible();
  expect(resolved.getByRole("region", { name: "Routing preview" })).toBeVisible();
});

it("shows a selected revision's comparison with the history it was picked from", async () => {
  setup({ selection: { revision: previous.id, activation: 1 } });
  const comparison = await screen.findByRole("heading", { name: "Selected revision comparison" });
  expect(screen.getByText(/Viewing release #1/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to the comparison" })).toHaveAttribute(
    "href",
    "#selected-revision-diff",
  );
  const history = window.document.getElementById("revision-history");
  const publish = window.document.getElementById("definition-section-publish");
  expect(
    publish!.compareDocumentPosition(history!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    history!.compareDocumentPosition(comparison) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("keeps the saved draft's comparison on the page beside a validated edit that is not saved", async () => {
  setup();
  await screen.findByRole("button", { name: "Add stage" });
  const review = within(screen.getByRole("region", { name: "Review changes" }));
  expect(review.queryByRole("heading", { name: "Saved draft" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /changed settings? or stages?/ })).toHaveAttribute(
    "href",
    "#saved-draft-diff",
  );

  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gpt-next" } });
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));

  expect(
    await review.findByRole("heading", { name: "Validated edit, not saved yet" }),
  ).toBeVisible();
  const savedDraft = window.document.getElementById("saved-draft-diff");
  expect(savedDraft).toContainElement(review.getByRole("heading", { name: "Saved draft" }));
  expect(within(savedDraft!).getByText("These definitions have matching settings.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Review changes" })).toHaveAttribute(
    "href",
    "#semantic-diff",
  );
});

it("keeps Review changes as a step before the first draft exists", async () => {
  setup({
    initialSnapshot: {
      ...freshFactory,
      baseline: { source },
      setup: { ...freshSetup, hasPipeline: true, pipelineAvailable: true },
    },
  });
  await screen.findByRole("button", { name: "Add stage" });
  expect(outlineTargets().slice(7, 10)).toEqual([
    "#definition-section-review",
    "#definition-section-test",
    "#definition-section-publish",
  ]);
  expect(
    within(screen.getByRole("region", { name: "Review changes" })).getByText(
      "Validate an edit to review what it would publish.",
    ),
  ).toBeVisible();
});

it("says which definition the MCP manifest shows while a past revision is selected", async () => {
  setup({ selection: { revision: previous.id, activation: 1 } });
  await screen.findByRole("heading", { name: "Selected revision comparison" });
  expect(
    screen.getByText(
      /MCP tool manifest and service credentials under Tools & access describe this selection/,
    ),
  ).toBeVisible();
  expect(
    screen.getByText(/Its sandbox check and execution profile are in Revision history/),
  ).toBeVisible();

  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gpt-next" } });
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));

  expect(await screen.findByText(/The MCP tool manifest shows your validated edit/)).toBeVisible();
});
