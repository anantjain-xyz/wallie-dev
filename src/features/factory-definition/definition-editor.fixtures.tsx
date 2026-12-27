import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import type {
  FactoryEditorActivation,
  FactoryEditorDocument,
  FactoryEditorSnapshot,
} from "@/lib/factory-definitions/editor-contracts";
import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";
import { modelRoutingPolicySchema } from "@/lib/model-routing/contracts";
import type { RoutingDraftEvidence } from "@/lib/model-routing/draft-contracts";

import { FactoryDefinitionEditor } from "./definition-editor";

export const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const workspaceId = id(1);
/** The default factory's endpoint, or a named factory's. */
const api = /^\/api\/workspaces\/[^/]+\/(factory-definition|factories\/[^/]+\/definition)/;
const createdAt = "2026-11-15T20:00:00Z";

export const source: SerialFactoryDefinition = {
  schemaVersion: 1,
  kind: "serial",
  pipeline: id(2),
  repository: id(3),
  sandboxProvider: "vercel",
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: null,
    stallTimeoutMs: 900_000,
    maxRetries: 3,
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

const routingConstraints = {
  qualityFloorBps: 8_000,
  minResolvedTrials: 5,
  maxMeanCostUsd: null,
  maxLatencyMs: null,
  minConfidenceBps: null,
};
/** The same definition with one reviewed routing rule, and the benchmark evidence for that rule. */
export const routedSource = {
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
        constraints: routingConstraints,
        onUnavailable: { kind: "escalate" },
      },
    ],
    onUnmatched: { kind: "escalate" },
  }),
};
export const routingReceipt: RoutingDraftEvidence = {
  version: 1,
  experimentId: id(74),
  candidateKey: "a".repeat(64),
  suite: { id: id(78), revisionId: id(79), purpose: "holdout", name: "Delivery suite" },
  scorerRevisionId: id(80),
  scorerName: "Delivery scorer",
  taskClassName: "Planning",
  definitionDigest: "c".repeat(64),
  replayPolicyRevisionId: id(81),
  replayPolicyDigest: "b".repeat(64),
  ruleId: id(71),
  capturedAt: createdAt,
  qualityPassRateBps: 9_000,
  resolvedTrials: 12,
  measuredMeanCostUsd: "0.08",
  constraints: routingConstraints,
  p95WallLatencyMs: null,
  isRecommended: true,
};

/** A saved record; every number has its own ID and digest. */
export function record(
  number: number,
  kind: FactoryEditorDocument["kind"],
  definition: SerialFactoryDefinition = source,
  extra: Partial<FactoryEditorDocument> = {},
): FactoryEditorDocument {
  const { pipeline, repository, executionPolicy, deliveryPolicy, skills, tools, ...rest } =
    definition;
  return {
    id: id(number),
    kind,
    createdAt,
    digest: number.toString(16).padStart(4, "0").repeat(16),
    sourceDraftId: null,
    source: definition,
    bundle: {
      schemaVersion: 1,
      kind: "serial",
      agent: rest.agent,
      sandboxProvider: rest.sandboxProvider,
      operatingRulesMd: rest.operatingRulesMd,
      ...(rest.modelRouting ? { modelRouting: rest.modelRouting } : {}),
      pipelineId: pipeline,
      repositoryId: repository,
      executionPolicyRevisionId: executionPolicy,
      deliveryPolicyRevisionId: deliveryPolicy,
      skillIds: skills,
      toolIds: tools,
      operatingRuleStageIds: [],
      stages: rest.stages.map((stage) => ({ ...stage, previousStageIds: [] })),
    },
    ...extra,
  };
}

type Reply = { ok: boolean; status: number; json: () => Promise<unknown> };
export const reply = (body: unknown, status = 200): Reply => ({
  ok: status < 300,
  status,
  json: async () => body,
});

type Evidence = NonNullable<FactoryEditorDocument["activationEvidence"]>;
type Release = FactoryEditorActivation & { evidence: Evidence };
type Body = Record<string, unknown> & { action?: string };
type Read = "snapshot" | "history" | "selection";

/** What a write that activated this release answers: the release without its evidence. */
export const receiptOf = (release: Release): FactoryEditorActivation => ({
  id: release.id,
  revisionId: release.revisionId,
  activationNumber: release.activationNumber,
  previousActivationNumber: release.previousActivationNumber,
  createdAt: release.createdAt,
});

/** The definition endpoints over one factory's state. A test decides how each request ends. */
export function factoryServer(initial: Partial<FactoryEditorSnapshot> = {}) {
  let created = 100;
  const releases: Release[] = [];
  const records = new Map<string, FactoryEditorDocument>();
  const add = (document: FactoryEditorDocument) => {
    records.set(document.id, document);
    return document;
  };
  const server = {
    /** Newest first. */
    releases,
    digest: (documentId: string) => records.get(documentId)!.digest,
    snapshot: {
      activationNumber: 0,
      published: null,
      draft: null,
      baseline: null,
      readySandboxProviders: ["vercel"],
      ...initial,
    } as FactoryEditorSnapshot,
    /** The bodies of the definition writes received, in order. */
    writes: [] as Body[],
    /** Whether a read is answered now; a returned promise holds its answer back. */
    onRead: (() => undefined) as (
      read: Read,
      query: URLSearchParams,
    ) => Promise<unknown> | number | void,
    /** What a write answers. `commit` applies it and returns its receipt. */
    onWrite: (_body: Body, commit: () => unknown): Reply => reply(commit()),
    activate(document: FactoryEditorDocument, evidence: Partial<Evidence> = {}) {
      add(document);
      const activationNumber = server.snapshot.activationNumber + 1;
      const release = {
        id: id(1000 + activationNumber),
        revisionId: document.id,
        activationNumber,
        previousActivationNumber: activationNumber - 1 || null,
        createdAt,
        evidence: {
          rollbackTargetActivationNumber: null,
          routingMode: "shadow" as const,
          canary: null,
          ...evidence,
        },
      };
      releases.unshift(release);
      server.snapshot = { ...server.snapshot, activationNumber, published: document };
      return release;
    },
    saveDraft(document: FactoryEditorDocument) {
      server.snapshot = { ...server.snapshot, draft: add(document) };
      return document;
    },
    /** Apply a valid write the way the endpoint does, and return its receipt. */
    commit(body: Body): unknown {
      const { draft } = server.snapshot;
      if (body.action === "rollback") {
        const release = server.activate(records.get(String(body.revisionId))!, {
          rollbackTargetActivationNumber: Number(body.targetActivationNumber),
        });
        return { activation: receiptOf(release) };
      }
      if (body.action === "publish" || body.action === "activate-routing") {
        const revision = record((created += 1), "revision", draft!.source, {
          digest: draft!.digest,
          sourceDraftId: draft!.id,
        });
        const release = server.activate(revision, {
          routingMode: body.action === "publish" ? "shadow" : "active",
        });
        const activation = receiptOf(release);
        server.snapshot = { ...server.snapshot, draft: null };
        return body.action === "activate-routing"
          ? { activation }
          : {
              snapshot: {
                activationNumber: activation.activationNumber,
                published: { id: revision.id, digest: revision.digest },
              },
            };
      }
      if (body.action === "create-pipeline") {
        const { setup } = server.snapshot;
        server.snapshot = {
          ...server.snapshot,
          baseline: { source: { ...source, stages: [] } },
          setup: setup && { ...setup, hasPipeline: true, pipelineAvailable: true },
        };
        return { id: source.pipeline };
      }
      const saved = server.saveDraft(record((created += 1), "draft", submitted(body)));
      return {
        draft: {
          id: saved.id,
          baseActivationNumber: body.expectedActivationNumber,
          canonicalDigest: saved.digest,
        },
      };
    },
  };
  const submitted = (body: Body) => {
    const input = body.source as { value?: SerialFactoryDefinition; text?: string };
    return input.value ?? (JSON.parse(String(input.text)) as SerialFactoryDefinition);
  };

  async function read(kind: Read, query: URLSearchParams, answer: () => unknown) {
    const held = server.onRead(kind, query);
    if (typeof held === "number") return reply({ error: "Unavailable." }, held);
    // The state answered is the one at the time of the request, however late it arrives.
    const body = answer();
    await held;
    return reply(body);
  }

  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    const { pathname, searchParams: query } = new URL(url, "http://localhost");
    const path = pathname.replace(api, "");
    const { snapshot } = server;
    if (options?.method === "POST") {
      const body = JSON.parse(String(options.body)) as Body;
      if (path === "/editor") {
        if (body.expectedActivationNumber !== snapshot.activationNumber)
          return reply({ error: "Changed." }, 409);
        if (body.expectedDraftId !== (snapshot.draft?.id ?? null))
          return reply({ error: "Changed." }, 409);
        return reply({ content: record((created += 1), "draft", submitted(body)) });
      }
      server.writes.push(body);
      return server.onWrite(body, () => server.commit(body));
    }
    if (path === "/editor") {
      const selected = query.get("revisionId") ?? query.get("draftId");
      if (!selected) return read("snapshot", query, () => ({ snapshot: server.snapshot }));
      const activationNumber = Number(query.get("activationNumber")) || undefined;
      return read("selection", query, () => ({
        document: {
          ...records.get(selected),
          activationNumber,
          activationEvidence: query.has("includeActivationEvidence")
            ? releases.find((release) => release.activationNumber === activationNumber)?.evidence
            : undefined,
        },
      }));
    }
    if (path === "") {
      const before = Number(query.get("beforeActivationNumber")) || Infinity;
      return read("history", query, () => ({
        factoryId: id(9),
        currentActivation: releases[0] ?? null,
        activations: releases.filter(({ activationNumber }) => activationNumber < before),
        nextBeforeActivationNumber: null,
      }));
    }
    if (path === "/candidate-tests") {
      const target = { kind: query.get("targetKind"), id: query.get("targetId") };
      return reply({
        tests: [
          {
            id: id(41),
            target,
            definitionDigest: query.get("digest"),
            baseActivationNumber: snapshot.activationNumber,
            policyVersion: 1,
            status: "passed",
            createdAt,
            finishedAt: createdAt,
            evidence: null,
            error: null,
          },
        ],
        eligibility: {
          eligible: true,
          reason: null,
          activationNumber: snapshot.activationNumber,
          testId: null,
          canTest: true,
          blocker: null,
        },
      });
    }
    if (path === "/capability-check") return reply({ check: null });
    return reply({ error: "Unavailable." }, 404);
  });
  return server;
}

/** Let every answered request, and what it renders, finish. */
export async function settle() {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
  }
}

type EditorProps = Partial<ComponentProps<typeof FactoryDefinitionEditor>>;

export async function openEditor(props: EditorProps = {}) {
  // A failed run leaves its page behind, which would mislead shrinking.
  cleanup();
  const editor = (change: EditorProps = {}) => (
    <FactoryDefinitionEditor
      repositories={[{ id: id(3), fullName: "acme/project", isArchived: false }]}
      selection={null}
      workspaceId={workspaceId}
      workspaceSlug="acme"
      {...props}
      {...change}
    />
  );
  const view = render(editor(), { wrapper: PortalRootProvider });
  await settle();
  return { ...view, update: (change: EditorProps) => view.rerender(editor(change)) };
}

/** The enabled button with this label, the last one when a dialog repeats it. */
export function enabledButton(label: string | RegExp) {
  return [...document.querySelectorAll("button")].findLast((button) => {
    // An action button also holds its pending label, hidden.
    const hidden = button.querySelector("[aria-hidden=true]")?.textContent ?? "";
    const text = button.textContent?.replace(hidden, "").trim() ?? "";
    const name = button.getAttribute("aria-label") ?? text;
    return (
      (typeof label === "string" ? name === label : label.test(name)) &&
      !button.matches(":disabled")
    );
  });
}

/** Click a button if it is offered and enabled. */
export async function press(label: string | RegExp) {
  const button = enabledButton(label);
  if (!button) return false;
  fireEvent.click(button);
  await settle();
  return true;
}

export const editRules = (text: string) =>
  fireEvent.change(document.getElementById("definition-field-operatingRulesMd")!, {
    target: { value: text },
  });
