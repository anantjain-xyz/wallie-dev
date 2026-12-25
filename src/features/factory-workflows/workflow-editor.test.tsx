// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { compileWorkflowGraph } from "@/lib/factory-definitions/workflow-compiler";
import { workflowGraphSchema } from "@/lib/factory-definitions/workflow-schema";
import {
  workflowAuthoringGraphSchema,
  type WorkflowAuthoringSnapshot,
  type WorkflowEditorCatalog,
} from "@/lib/factory-workflows/authoring-contracts";

import { WorkflowEditor } from "./workflow-editor";
import { defaultDelegationPolicy } from "./editor-graph";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

function id(value: number) {
  return `65520000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

const digest = "a".repeat(64);
const endpoint = "/api/factory-workflow";
const missingPrompt = id(7);
const laterPrompt = { id: id(8), label: "Later revision" };
const promptCursor = { id: id(12), createdAt: "2026-11-22T23:00:00.000123+00:00" };
const baseDefinition = { activationId: id(1), revisionId: id(2), digest };
const initial: WorkflowAuthoringSnapshot = {
  workflowId: id(3),
  displayName: "Release",
  baseDefinition,
  draftBaseDefinition: baseDefinition,
  activationId: null,
  draftId: id(4),
  draftDigest: digest,
  graph: workflowGraphSchema.parse({
    schemaVersion: 1,
    kind: "graph",
    entryNodeId: "build",
    nodes: [{ id: "build", kind: "agent", agentPromptRevisionId: missingPrompt }],
    edges: [],
    grants: [],
  }),
  recentDrafts: [],
  publishedDraftId: null,
  publishedGraphRevisionId: null,
  selectedDraftId: null,
  selectedDraftGraph: null,
  selectedDraftDigest: null,
  selectedDraftBaseDefinition: null,
};
const choices: WorkflowEditorCatalog = {
  prompts: [],
  approvers: [],
  profiles: [],
  writers: [],
  grant: { id: id(5), version: 1 },
  nextCursors: { writers: null, prompts: promptCursor, approvers: null, profiles: null },
};

function openEditor(
  snapshot = initial,
  editorChoices = choices,
  recoveryOwner = id(31),
  canOpenPipeline = true,
) {
  return render(
    <PortalRootProvider>
      <WorkflowEditor
        initial={snapshot}
        choices={editorChoices}
        workspaceSlug="acme"
        factoryId={id(6)}
        canOpenPipeline={canOpenPipeline}
        endpoint={endpoint}
        recoveryOwner={recoveryOwner}
      />
    </PortalRootProvider>,
  );
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  router.push.mockClear();
  vi.unstubAllGlobals();
});

it("opens every part of the workflow as a numbered section listed on this page", () => {
  openEditor({
    ...initial,
    recentDrafts: [{ id: initial.draftId!, revision: 2 }],
  });
  expect(screen.queryByRole("group", { name: "Workflow editor view" })).toBeNull();
  expect(document.querySelector("details")).toBeNull();
  const sections = ["Steps", "Transitions", "Access & limits", "Publish", "Recent drafts"];
  for (const name of sections) {
    expect(screen.getByRole("heading", { level: 2, name })).toBeVisible();
  }
  const nav = within(screen.getByRole("navigation", { name: "On this page" }));
  expect(nav.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
    "#workflow-steps",
    "#workflow-transitions",
    "#workflow-limits",
    "#workflow-publish",
    "#recent-drafts",
    "#workflow-delete",
  ]);
  // The header action and the "On this page" entry both jump to the drafts.
  for (const link of screen.getAllByRole("link", { name: "Recent drafts" })) {
    expect(link).toHaveAttribute("href", "#recent-drafts");
  }
  expect(screen.getByRole("link", { name: "Back to workflows" })).toHaveAttribute(
    "href",
    `/w/acme/workflows?factory=${id(6)}`,
  );
  const bar = within(screen.getByRole("group", { name: "Draft actions" }));
  expect(bar.getByRole("button", { name: "Save draft" })).toBeDisabled();
  expect(screen.getByText("No unsaved edits")).toBeVisible();
  expect(screen.getByRole("button", { name: "Delete draft: Release" })).toBeVisible();
});

it("marks edited sections and opens one step at a time", () => {
  openEditor();
  const nav = within(screen.getByRole("navigation", { name: "On this page" }));
  expect(nav.getByRole("link", { name: "Steps" })).toBeVisible();
  const steps = within(screen.getByRole("list", { name: "Workflow steps" }));
  const first = steps.getByRole("button", { name: /^1\. Agent/ });
  expect(first).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(screen.getByRole("button", { name: "Add step" }));
  expect(nav.getByRole("link", { name: "Steps Edited" })).toBeVisible();
  expect(first).toHaveAttribute("aria-expanded", "false");
  const added = steps.getByRole("button", { name: /Checkpoint/ });
  expect(added).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("combobox", { name: "Step kind" })).toHaveFocus();
  fireEvent.click(added);
  expect(added).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("combobox", { name: "Step kind" })).toBeNull();
  fireEvent.click(
    within(screen.getByRole("group", { name: "Workflow graph" })).getByRole("button", {
      name: /Checkpoint/,
    }),
  );
  expect(added).toHaveAttribute("aria-expanded", "true");
  expect(added).toHaveFocus();
});

it("keeps later choices on a same-base reload and preserves the saved missing prompt", async () => {
  const fetch = vi.fn(async (url: string) =>
    url.includes("includeChoices")
      ? Response.json({ snapshot: initial, choices })
      : Response.json({ catalog: "prompts", items: [laterPrompt], nextCursor: null }),
  );
  vi.stubGlobal("fetch", fetch);
  openEditor();

  const prompt = screen.getByRole("combobox", { name: "Agent prompt revision" });
  expect(prompt).toHaveAttribute("data-value", missingPrompt);
  fireEvent.click(screen.getByRole("button", { name: "Load more prompt revisions" }));
  await screen.findByText("More prompt revisions loaded.");
  const query = new URLSearchParams({
    catalog: "prompts",
    afterId: promptCursor.id,
    afterCreatedAt: promptCursor.createdAt,
  });
  expect(fetch).toHaveBeenCalledWith(`${endpoint}?${query}`, {
    cache: "no-store",
  });
  fireEvent.click(screen.getByRole("button", { name: "Load latest draft" }));
  await screen.findByText("Latest draft loaded.");
  expect(prompt).toHaveAttribute("data-value", missingPrompt);
  fireEvent.click(prompt);
  fireEvent.click(await screen.findByRole("option", { name: laterPrompt.label }));
  expect(prompt).toHaveAttribute("data-value", laterPrompt.id);
});

it.each([
  {
    catalog: "prompts",
    label: "prompt revisions",
    field: "Agent prompt revision",
    item: laterPrompt,
  },
  {
    catalog: "profiles",
    label: "execution profiles",
    field: "Delegated execution profile",
    item: { id: id(9), label: "Later execution profile", digest },
  },
])(
  "uses a fresh $catalog cursor after reloading a previously exhausted catalog",
  async ({ catalog, label, field, item }) => {
    const exhausted = { ...choices, nextCursors: { ...choices.nextCursors, prompts: null } };
    const freshCursor = { ...promptCursor, id: id(10) };
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("?includeChoices=true")
        ? Response.json({
            snapshot: initial,
            choices: {
              ...exhausted,
              nextCursors: { ...exhausted.nextCursors, [catalog]: freshCursor },
            },
          })
        : Response.json({ catalog, items: [item], nextCursor: null }),
    );
    vi.stubGlobal("fetch", fetch);
    openEditor(initial, exhausted);

    const name = `Load more ${label}`;
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load latest draft" }));
    await screen.findByText("Latest draft loaded.");
    fireEvent.click(screen.getByRole("button", { name }));
    await screen.findByText(`More ${label} loaded.`);
    const query = new URLSearchParams({
      catalog,
      afterId: freshCursor.id,
      afterCreatedAt: freshCursor.createdAt,
    });
    expect(fetch).toHaveBeenCalledWith(`${endpoint}?${query}`, { cache: "no-store" });
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: field }));
    expect(screen.getByRole("option", { name: item.label })).toBeInTheDocument();
  },
);

it("uses the new exact grant after loading a draft with a switched base activation", async () => {
  const nextGrant = { id: id(9), version: 2 };
  const nextBase = { activationId: id(10), revisionId: id(11), digest: "b".repeat(64) };
  const fetch = vi.fn(async () =>
    Response.json({
      snapshot: { ...initial, baseDefinition: nextBase, draftBaseDefinition: nextBase },
      choices: { ...choices, grant: nextGrant },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  openEditor();
  expect(screen.getByRole("heading", { level: 2, name: "Access & limits" })).toBeVisible();
  expect(screen.getByLabelText("Use approved factory grant · Version 1")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Load latest draft" }));
  await screen.findByText("Latest draft loaded.");
  expect(fetch).toHaveBeenCalledWith(`${endpoint}?includeChoices=true`, { cache: "no-store" });
  expect(screen.queryByLabelText("Use approved factory grant · Version 1")).toBeNull();
  expect(screen.getByLabelText("Use approved factory grant · Version 2")).toBeInTheDocument();
});

it("rebases and publishes after removing the previous primary grant and retaining the secondary writer", async () => {
  const former = { id: id(13), version: 1 };
  const current = { id: id(14), version: 2 };
  const secondary = { id: id(15), version: 3 };
  const secondaryRepositoryId = id(16);
  const nextBase = { activationId: id(17), revisionId: id(18), digest: "b".repeat(64) };
  const nextDraft = id(19);
  const nextActivation = id(20);
  const profile = { definitionRevisionId: id(21), definitionDigest: digest };
  const graph = workflowGraphSchema.parse({
    schemaVersion: 1,
    kind: "graph",
    entryNodeId: "split",
    nodes: [
      { id: "split", kind: "branch" },
      { id: "primary", kind: "agent", agentPromptRevisionId: missingPrompt, grantId: former.id },
      { id: "docs", kind: "agent", agentPromptRevisionId: missingPrompt, grantId: secondary.id },
      { id: "join", kind: "join" },
      { id: "approve", kind: "human-gate", anyoneCanApprove: true, approverMemberIds: [] },
    ],
    edges: [
      { id: "main-work", from: "split", to: "primary", kind: "branch", required: true },
      { id: "docs-work", from: "split", to: "docs", kind: "branch", required: true },
      { id: "main-result", from: "primary", to: "join", kind: "branch-result" },
      { id: "docs-result", from: "docs", to: "join", kind: "branch-result" },
      { id: "approval", from: "join", to: "approve", kind: "next" },
    ],
    grants: [former, secondary],
    delegationPolicy: { ...defaultDelegationPolicy, targets: { primary: profile, docs: profile } },
    repositorySets: {
      join: [
        {
          repositoryId: secondaryRepositoryId,
          writerGrant: secondary,
          branchEdgeIds: ["docs-work"],
        },
      ],
    },
  });
  const original = { ...initial, graph };
  const switched = { ...original, baseDefinition: nextBase };
  const workspaceId = id(22);
  const compile = (value: unknown) =>
    compileWorkflowGraph(
      { kind: "structured", value },
      {
        workspaceId,
        agentPromptRevisions: [{ id: missingPrompt, workspaceId }],
        approvers: [],
        approvedGrants: [current, secondary].map((grant) => ({ ...grant, workspaceId })),
      },
    );
  expect(compile(graph)).toMatchObject({
    ok: false,
    diagnostics: [expect.objectContaining({ code: "invalid_grant", path: ["grants", 0] })],
  });

  let saved: WorkflowAuthoringSnapshot | undefined;
  const fetch = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("?includeChoices=true"))
      return Response.json({ snapshot: switched, choices: { ...choices, grant: current } });
    if (options?.method === "POST") {
      const command = JSON.parse(String(options.body));
      if (command.action === "save") {
        const repaired = {
          ...graph,
          grants: [current, secondary],
          nodes: graph.nodes.map((node) =>
            node.id === "primary" ? { ...node, grantId: undefined } : node,
          ),
        };
        expect(command).toMatchObject({
          rebase: true,
          expected: { draftId: original.draftId, baseDefinition: nextBase },
        });
        expect(command.graph).toEqual(JSON.parse(JSON.stringify(repaired)));
        const result = compile(command.graph);
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
        saved = {
          ...switched,
          graph: result.bundle,
          draftId: nextDraft,
          draftDigest: result.canonicalDigest,
          draftBaseDefinition: nextBase,
          selectedDraftId: nextDraft,
          selectedDraftGraph: result.bundle,
          selectedDraftDigest: result.canonicalDigest,
          selectedDraftBaseDefinition: nextBase,
        };
        return Response.json({
          action: "save",
          receipt: { draftId: nextDraft, digest: result.canonicalDigest, created: true },
        });
      }
      if (command.action === "publish" && saved) {
        expect(command.expected).toEqual({
          draftId: nextDraft,
          activationId: null,
          baseDefinition: nextBase,
        });
        const graphRevisionId = id(23);
        saved = {
          ...saved,
          activationId: nextActivation,
          publishedDraftId: nextDraft,
          publishedGraphRevisionId: graphRevisionId,
        };
        return Response.json({
          action: "publish",
          receipt: {
            draftId: nextDraft,
            digest: saved.draftDigest,
            created: true,
            activationId: nextActivation,
            graphRevisionId,
          },
        });
      }
    }
    if (saved && url === `${endpoint}?draftId=${nextDraft}`) return Response.json(saved);
    throw new Error(`Unexpected editor request for ${url}.`);
  });
  vi.stubGlobal("fetch", fetch);
  openEditor(original, { ...choices, grant: former });
  const removeObsolete = "Remove obsolete factory grants";
  expect(screen.queryByRole("button", { name: removeObsolete })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Load latest draft" }));
  await screen.findByText("Latest draft loaded.");
  fireEvent.click(screen.getByRole("button", { name: removeObsolete }));
  expect(screen.queryByRole("button", { name: removeObsolete })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Use approved factory grant · Version 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Update and save draft" }));
  await screen.findByText("Draft saved.");

  fireEvent.click(screen.getByRole("button", { name: "Publish draft" }));
  await screen.findByText("Workflow published.");
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("focuses the same diagnostic again after selecting another step", async () => {
  const snapshot = {
    ...initial,
    graph: workflowGraphSchema.parse({
      schemaVersion: 1,
      kind: "graph",
      entryNodeId: "prepare",
      nodes: [
        { id: "prepare", kind: "deterministic", operation: "checkpoint" },
        { id: "verify", kind: "deterministic", operation: "policy" },
      ],
      edges: [{ id: "next", kind: "next", from: "prepare", to: "verify" }],
      grants: [],
    }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        {
          error: "Resolve the workflow diagnostics.",
          diagnostics: [{ path: ["nodes", 1, "id"], message: "Check the second step." }],
        },
        { status: 422 },
      ),
    ),
  );
  openEditor(snapshot);

  fireEvent.change(screen.getByRole("textbox", { name: "Step ID" }), {
    target: { value: "prepare-source" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  const diagnostic = await screen.findByRole("button", { name: /Check the second step/ });
  expect(screen.getByRole("textbox", { name: "Step ID" })).toHaveValue("verify");

  const steps = screen.getByRole("list", { name: "Workflow steps" });
  fireEvent.click(within(steps).getByRole("button", { name: /Checkpoint/ }));
  expect(screen.getByRole("textbox", { name: "Step ID" })).toHaveValue("prepare-source");
  fireEvent.click(diagnostic);
  const field = screen.getByRole("textbox", { name: "Step ID" });
  expect(field).toHaveValue("verify");
  expect(field).toHaveFocus();
});

it("saves and publishes the product template with scoped roles and source-stage approval", async () => {
  const template = { id: "product-delivery", version: 1 } as const;
  const empty: WorkflowAuthoringSnapshot = {
    ...initial,
    template,
    graph: null,
    draftId: null,
    draftDigest: null,
    draftBaseDefinition: null,
  };
  const prompt = { id: id(31), label: "Configured writer prompt" };
  const reviewer = { id: id(32), label: "Review exact evidence" };
  const profile = { id: id(33), digest, label: "Activated role" };
  const approver = id(34);
  const draftId = id(35);
  const activationId = id(36);
  const graphRevisionId = id(37);
  let saved: WorkflowAuthoringSnapshot | undefined;
  const fetch = vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      const command = JSON.parse(String(options.body));
      if (command.action === "save") {
        expect(command.expected).toEqual({ draftId: null, activationId: null, baseDefinition });
        const graph = workflowGraphSchema.parse(command.graph);
        expect(graph).toMatchObject({
          entryNodeId: "scope.approval",
          nodes: expect.arrayContaining([
            {
              id: "scope.approval",
              kind: "human-gate",
              anyoneCanApprove: false,
              approverMemberIds: [approver],
            },
            {
              id: "final.approval",
              kind: "human-gate",
              anyoneCanApprove: false,
              approverMemberIds: [approver],
            },
            expect.objectContaining({ kind: "route", agentPromptRevisionId: prompt.id }),
            expect.objectContaining({ kind: "review", reviewerPromptRevisionId: reviewer.id }),
          ]),
          routePolicy: {
            nodes: {
              "triage.route": {
                foremanProfile: {
                  definitionRevisionId: profile.id,
                  definitionDigest: profile.digest,
                },
              },
            },
          },
        });
        saved = {
          ...empty,
          graph,
          draftId,
          draftDigest: digest,
          draftBaseDefinition: baseDefinition,
          selectedDraftId: draftId,
          selectedDraftGraph: graph,
          selectedDraftDigest: digest,
          selectedDraftBaseDefinition: baseDefinition,
        };
        return Response.json({ action: "save", receipt: { draftId, digest, created: true } });
      }
      if (command.action === "publish" && saved) {
        expect(command.expected).toEqual({ draftId, activationId: null, baseDefinition });
        saved = {
          ...saved,
          activationId,
          publishedDraftId: draftId,
          publishedGraphRevisionId: graphRevisionId,
        };
        return Response.json({
          action: "publish",
          receipt: { draftId, digest, created: true, activationId, graphRevisionId },
        });
      }
    }
    if (saved && url === `${endpoint}?draftId=${draftId}`) return Response.json(saved);
    throw new Error(`Unexpected template request for ${url}.`);
  });
  vi.stubGlobal("fetch", fetch);
  openEditor(empty, {
    ...choices,
    prompts: [prompt, reviewer],
    profiles: [{ ...profile, templateRole: { promptRevisionId: prompt.id, canRunForeman: true } }],
    templateSource: {
      label: "Specification",
      anyoneCanApprove: false,
      approverMemberIds: [approver],
      hasRequiredEvidence: true,
      canDraftProductScope: true,
    },
  });

  const save = screen.getByRole("button", { name: "Save draft" });
  expect(save).toBeEnabled();
  for (const role of ["Foreman profile", "Implementation profile", "Support profile"]) {
    fireEvent.click(screen.getByRole("combobox", { name: role }));
    fireEvent.click(await screen.findByRole("option", { name: /Activated role/ }));
  }
  fireEvent.click(screen.getByRole("combobox", { name: "Reviewer prompt revision" }));
  fireEvent.click(await screen.findByRole("option", { name: reviewer.label }));
  expect(save).toBeDisabled();
  expect(
    screen.getByText("Use template in draft to apply the selected roles before saving."),
  ).toBeVisible();
  fireEvent.click(save);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use template in draft" }));
  expect(save).toBeEnabled();
  expect(screen.getByRole("textbox", { name: "Step ID" })).toHaveValue("scope.approval");
  fireEvent.click(save);
  await screen.findByText("Draft saved.");
  fireEvent.click(screen.getByRole("button", { name: "Publish draft" }));
  await screen.findByText("Workflow published.");
});

it("keeps selected template roles available after the starter graph is edited", async () => {
  const template = { id: "product-delivery", version: 1 } as const;
  const empty: WorkflowAuthoringSnapshot = {
    ...initial,
    template,
    graph: null,
    draftId: null,
    draftDigest: null,
    draftBaseDefinition: null,
  };
  const prompt = { id: id(61), label: "Configured writer prompt" };
  const reviewer = { id: id(62), label: "Review exact evidence" };
  const profile = { id: id(63), digest, label: "Activated role" };
  const approver = id(64);
  const draftId = id(65);
  const fetch = vi.fn<typeof globalThis.fetch>();
  fetch.mockImplementationOnce(async (_, options) => {
    const command = JSON.parse(String(options?.body));
    expect(command.action).toBe("save");
    const graph = workflowAuthoringGraphSchema.parse(command.graph);
    expect(graph.entryNodeId).toBe("confirm-scope");
    expect(JSON.stringify(graph)).not.toContain(profile.id);
    const saved: WorkflowAuthoringSnapshot = {
      ...empty,
      graph,
      draftId,
      draftDigest: digest,
      draftBaseDefinition: baseDefinition,
      selectedDraftId: draftId,
      selectedDraftGraph: graph,
      selectedDraftDigest: digest,
      selectedDraftBaseDefinition: baseDefinition,
      recentDrafts: [{ id: draftId, revision: 1 }],
    };
    fetch.mockResolvedValueOnce(Response.json(saved));
    return Response.json({ action: "save", receipt: { draftId, digest, created: true } });
  });
  vi.stubGlobal("fetch", fetch);
  openEditor(empty, {
    ...choices,
    prompts: [prompt, reviewer],
    profiles: [{ ...profile, templateRole: { promptRevisionId: prompt.id, canRunForeman: true } }],
    templateSource: {
      label: "Specification",
      anyoneCanApprove: false,
      approverMemberIds: [approver],
      hasRequiredEvidence: true,
      canDraftProductScope: true,
    },
  });

  const save = screen.getByRole("button", { name: "Save draft" });
  for (const role of ["Foreman profile", "Implementation profile", "Support profile"]) {
    fireEvent.click(screen.getByRole("combobox", { name: role }));
    fireEvent.click(await screen.findByRole("option", { name: /Activated role/ }));
  }
  fireEvent.click(screen.getByRole("combobox", { name: "Reviewer prompt revision" }));
  fireEvent.click(await screen.findByRole("option", { name: reviewer.label }));
  fireEvent.change(screen.getByRole("textbox", { name: "Step ID" }), {
    target: { value: "confirm-scope" },
  });

  expect(screen.getByRole("heading", { name: "Template roles" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Use template in draft" })).toBeEnabled();
  expect(save).toBeDisabled();
  expect(
    screen.getByText("Use template in draft to apply the selected roles before saving."),
  ).toBeVisible();
  fireEvent.click(save);
  expect(fetch).not.toHaveBeenCalled();

  for (const [role, emptyOption] of [
    ["Foreman profile", "Choose an activated Codex or OpenCode + OpenRouter profile"],
    ["Implementation profile", "Choose a required branch profile"],
    ["Support profile", "Choose an optional branch profile"],
    ["Reviewer prompt revision", "Choose a reviewer prompt"],
  ] as const) {
    fireEvent.click(screen.getByRole("combobox", { name: role }));
    fireEvent.click(await screen.findByRole("option", { name: emptyOption }));
  }
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await screen.findByText("Draft saved.");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
});

it.each([
  {
    name: "with an incomplete definition",
    base: baseDefinition,
    blockers: [
      {
        code: "execution-grant",
        message: "Select an execution grant instead of Use session creator.",
      },
      { code: "service-credential", message: "Bind a service credential to the execution grant." },
    ],
  },
  {
    name: "before the first definition is published",
    base: null,
    blockers: [{ code: "definition", message: "Publish the factory’s first definition." }],
  },
] satisfies {
  name: string;
  base: typeof baseDefinition | null;
  blockers: NonNullable<WorkflowEditorCatalog["productDeliveryPublishBlockers"]>;
}[])("saves edited Product delivery steps $name", async ({ base, blockers }) => {
  const empty: WorkflowAuthoringSnapshot = {
    ...initial,
    template: { id: "product-delivery", version: 1 },
    baseDefinition: base,
    graph: null,
    draftId: null,
    draftDigest: null,
    draftBaseDefinition: null,
  };
  const draftId = id(51);
  const fetch = vi.fn<typeof globalThis.fetch>();
  fetch.mockImplementationOnce(async (_, options) => {
    const command = JSON.parse(String(options?.body));
    expect(command.action).toBe("save");
    expect(command.expected.baseDefinition).toEqual(base);
    const graph = workflowAuthoringGraphSchema.parse(command.graph);
    expect(graph.entryNodeId).toBe("confirm-scope");
    expect(graph.nodes).toContainEqual({
      id: "triage.route",
      kind: "route",
      agentPromptRevisionId: "",
    });
    const saved: WorkflowAuthoringSnapshot = {
      ...empty,
      graph,
      draftId,
      draftDigest: digest,
      draftBaseDefinition: base,
      selectedDraftId: draftId,
      selectedDraftGraph: graph,
      selectedDraftDigest: digest,
      selectedDraftBaseDefinition: base,
      recentDrafts: [{ id: draftId, revision: 1 }],
    };
    fetch.mockResolvedValueOnce(Response.json(saved));
    return Response.json({ action: "save", receipt: { draftId, digest, created: true } });
  });
  vi.stubGlobal("fetch", fetch);
  openEditor(empty, {
    ...choices,
    grant: null,
    productDeliveryPublishBlockers: blockers,
  });

  const requirements = within(screen.getByRole("region", { name: "Before publishing" }));
  for (const { message } of blockers) expect(requirements.getByText(message)).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "Step ID" }), {
    target: { value: "confirm-scope" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(screen.getByRole("textbox", { name: "Step ID" })).toHaveValue("confirm-scope");
  expect(screen.getByRole("button", { name: "Publish draft 1" })).toBeDisabled();
  fireEvent.click(
    requirements.getByRole("button", { name: "Choose an agent prompt for triage.route." }),
  );
  expect(screen.getByRole("combobox", { name: "Agent prompt revision" })).toHaveFocus();
});

it("shows the specific publish rejection and keeps the saved draft open", async () => {
  const error =
    'Workflow step "work.join" requires its source to pin a delivery policy with valid required evidence.';
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ error }, { status: 422 })));
  openEditor();
  fireEvent.click(screen.getByRole("button", { name: "Publish draft" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(error);
  expect(screen.getByText("Not published")).toBeVisible();
  expect(screen.getByRole("button", { name: "Load latest draft" })).toBeEnabled();
});

it("protects template picks before applying the template and clears the warning if reverted", async () => {
  const profile = {
    id: id(44),
    digest,
    label: "Activated role",
    templateRole: { promptRevisionId: laterPrompt.id, canRunForeman: true },
  };
  openEditor(
    {
      ...initial,
      template: { id: "incident-analysis", version: 1 },
      graph: null,
      draftId: null,
      draftBaseDefinition: null,
      draftDigest: null,
    },
    {
      ...choices,
      profiles: [profile],
      templateSource: {
        label: "Approval",
        anyoneCanApprove: true,
        approverMemberIds: [],
        hasRequiredEvidence: false,
        canDraftProductScope: false,
      },
    },
  );
  const foreman = screen.getByRole("combobox", { name: "Foreman profile" });
  fireEvent.click(foreman);
  fireEvent.click(await screen.findByRole("option", { name: "Activated role" }));
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  const all = screen.getByRole("link", { name: "Back to workflows" });
  all.focus();
  fireEvent.click(all);
  const dialog = await screen.findByRole("alertdialog", { name: "Leave this workflow?" });
  const keep = within(dialog).getByRole("button", { name: "Keep editing" });
  expect(keep).toHaveFocus();
  fireEvent.click(keep);
  expect(router.push).not.toHaveBeenCalled();
  expect(foreman).toHaveAttribute("data-value", profile.id);
  fireEvent.click(foreman);
  fireEvent.click(
    await screen.findByRole("option", {
      name: "Choose an activated Codex or OpenCode + OpenRouter profile",
    }),
  );
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  expect(window.sessionStorage.length).toBe(0);
});

it("keeps stale edits until reload is confirmed, then restores a kept copy without publishing it", async () => {
  const liveId = id(45);
  const newer = {
    ...initial,
    draftId: id(46),
    activationId: id(47),
    publishedDraftId: liveId,
    recentDrafts: [
      { id: id(46), revision: 25 },
      { id: liveId, revision: 1 },
    ],
  };
  const fetch = vi.fn(async (url: string) =>
    url.endsWith("includeChoices=true")
      ? Response.json({ snapshot: newer, choices })
      : Response.json({ error: "Draft changed." }, { status: 409 }),
  );
  vi.stubGlobal("fetch", fetch);
  openEditor();
  fireEvent.click(screen.getByRole("button", { name: "Add step" }));
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText(/Your edits are still here/);
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Load latest draft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Load latest draft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Keep copy and load latest" }));
  expect(await screen.findByText("Draft 25", { selector: "dd" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "From draft 1" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Publish draft 25" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Review recovery copy" }));
  expect(await screen.findByText(/This copy predates the latest draft/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Restore as unsaved changes" }));
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Publish draft 25" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(
    within(screen.getByRole("list", { name: "Workflow steps" })).getByRole("button", {
      name: /Checkpoint/,
    }),
  ).toBeInTheDocument();
});

it("keeps the map, the step list and their edits in step", () => {
  openEditor();
  const map = within(screen.getByRole("group", { name: "Workflow graph" }));
  const steps = within(screen.getByRole("list", { name: "Workflow steps" }));
  fireEvent.click(screen.getByRole("button", { name: "Add step" }));
  const id = screen.getByRole("textbox", { name: "Step ID" });
  fireEvent.change(id, { target: { value: "custom-checkpoint" } });
  expect(map.getByRole("button", { name: /Checkpoint/, pressed: true })).toBeVisible();

  fireEvent.click(map.getByRole("button", { name: /^Agent/ }));
  expect(steps.getByRole("button", { name: /^1\. Agent/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(map.getByRole("button", { name: /Checkpoint/, pressed: false })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Step ID" })).toHaveValue("build");
  fireEvent.click(map.getByRole("button", { name: /Checkpoint/ }));
  expect(screen.getByRole("textbox", { name: "Step ID" })).toHaveValue("custom-checkpoint");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(screen.getByRole("button", { name: "Publish draft" })).toBeDisabled();
});

it.each([true, false])(
  "shows a Runtime & Releases link only with workspace permission (%s)",
  (permission) => {
    openEditor({ ...initial, baseDefinition: null }, choices, id(31), permission);
    if (permission) {
      expect(screen.getByRole("link", { name: "Open Runtime & Releases" })).toHaveAttribute(
        "href",
        `/w/acme/definition?factory=${id(6)}`,
      );
    } else {
      expect(screen.queryByRole("link", { name: "Open Runtime & Releases" })).toBeNull();
      expect(
        screen.getByText(
          "Ask a workspace owner or admin to publish a factory definition in Runtime & Releases.",
        ),
      ).toBeVisible();
    }
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  },
);

it.each(["transport", "acknowledged"])(
  "checks a %s save and keeps edits made after it",
  async (kind) => {
    const draftId = id(91);
    const receipt = { action: "save", receipt: { draftId, digest, created: true } };
    const fetch = vi.fn<typeof globalThis.fetch>();
    const submitted = () => {
      const command = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
      const graph = workflowGraphSchema.parse(command.graph);
      return Response.json({
        ...initial,
        graph,
        draftId,
        selectedDraftId: draftId,
        selectedDraftGraph: graph,
        selectedDraftDigest: digest,
      });
    };
    if (kind === "transport") {
      fetch
        .mockRejectedValueOnce(new TypeError("connection lost"))
        .mockResolvedValueOnce(Response.json({ result: receipt }))
        .mockImplementationOnce(async () => submitted());
    } else {
      fetch
        .mockResolvedValueOnce(Response.json(receipt))
        .mockResolvedValueOnce(Response.json({ error: "Read unavailable." }, { status: 503 }))
        .mockImplementationOnce(async () => submitted());
    }
    vi.stubGlobal("fetch", fetch);
    openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Add step" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    const check = await screen.findByRole("button", { name: "Check change status" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      kind === "transport" ? "Couldn’t confirm" : "Draft saved",
    );
    expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add step" }));
    fireEvent.click(check);
    await screen.findByText("Draft saved. Your newer edits are still here.");
    expect(screen.getByText("Unsaved changes")).toBeVisible();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      endpoint,
      kind === "transport" ? `${endpoint}?check=receipt` : `${endpoint}?draftId=${draftId}`,
      `${endpoint}?draftId=${draftId}`,
    ]);
    if (kind === "transport") {
      const lookup = fetch.mock.calls[1]?.[1];
      expect(lookup?.method).toBe("POST");
      expect(JSON.parse(String(lookup?.body))).toEqual({
        action: "check-receipt",
        command: JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)),
      });
    }
    expect(
      fetch.mock.calls.filter(([url, init]) => url === endpoint && init?.method === "POST"),
    ).toHaveLength(1);
  },
);

it("offers interrupted changes only to their owner and can open the history link after discard", async () => {
  const liveId = id(48);
  const current = {
    ...initial,
    activationId: id(49),
    publishedDraftId: liveId,
    recentDrafts: [
      { id: initial.draftId!, revision: 4 },
      { id: liveId, revision: 2 },
    ],
  };
  const { unmount } = openEditor(current);
  fireEvent.click(screen.getByRole("button", { name: "Add step" }));
  unmount();
  const asOtherOwner = openEditor(current, choices, id(54));
  expect(screen.queryByRole("button", { name: "Review recovery copy" })).toBeNull();
  asOtherOwner.unmount();
  openEditor(current);
  fireEvent.click(screen.getByRole("button", { name: "Review recovery copy" }));
  fireEvent.click(await screen.findByRole("button", { name: "Restore as unsaved changes" }));
  const liveLink = screen.getByRole("link", { name: "From draft 2" });
  fireEvent.click(liveLink);
  fireEvent.click(await screen.findByRole("button", { name: "Discard changes and leave" }));
  expect(router.push).toHaveBeenCalledWith(liveLink.getAttribute("href"));
  expect(window.sessionStorage.length).toBe(0);
});

describe("a recovery copy from an earlier visit", () => {
  const steps = () =>
    within(screen.getByRole("list", { name: "Workflow steps" })).getAllByRole("listitem").length;
  const addSteps = (count: number) => {
    for (let added = 0; added < count; added += 1)
      fireEvent.click(screen.getByRole("button", { name: "Add step" }));
  };
  const reopen = () => {
    cleanup();
    openEditor();
  };
  async function restore(name: string) {
    fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore as unsaved changes" }));
  }

  it("survives new edits, and another visit, until it is restored", async () => {
    openEditor();
    const saved = steps();
    addSteps(5);
    reopen();
    addSteps(1);
    expect(screen.getByRole("button", { name: "Review recovery copy" })).toBeVisible();

    reopen();
    addSteps(2);
    reopen();
    // Two earlier visits are kept apart from the last one, oldest first.
    expect(screen.getAllByRole("button", { name: /^Review / })).toHaveLength(3);
    await restore("Review recovery copy");
    expect(steps()).toBe(saved + 5);
    await restore("Review recovery copy");
    expect(steps()).toBe(saved + 1);
  });

  it("stays on offer when new edits are undone, and goes when it is removed", () => {
    openEditor();
    addSteps(5);
    reopen();
    addSteps(1);
    fireEvent.click(screen.getByRole("button", { name: /^(Delete|Remove) step/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove recovery copy" }));
    expect(screen.queryByRole("button", { name: "Review recovery copy" })).toBeNull();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("is not overwritten when the tab cannot store it apart from new edits", async () => {
    openEditor();
    const saved = steps();
    addSteps(5);
    reopen();
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    addSteps(1);
    full.mockRestore();
    reopen();
    await restore("Review recovery copy");
    expect(steps()).toBe(saved + 5);
  });
});

it("distinguishes old and live historical deep links without enabling mutations", () => {
  const liveId = id(51);
  const oldId = id(52);
  const current = {
    ...initial,
    activationId: id(53),
    publishedDraftId: liveId,
    selectedDraftId: oldId,
    selectedDraftGraph: initial.graph,
    recentDrafts: [
      { id: initial.draftId!, revision: 25 },
      { id: liveId, revision: 3 },
      { id: oldId, revision: 1 },
    ],
  };
  const { unmount } = openEditor(current);
  expect(screen.getByText("Draft 1 · Read only")).toBeInTheDocument();
  expect(screen.getByText(/Viewing an earlier draft/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open current draft" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Publish draft/ })).toBeNull();
  unmount();
  openEditor({ ...current, selectedDraftId: liveId });
  expect(screen.getByText("Draft 3 · Read only")).toBeInTheDocument();
  expect(screen.getByText("From draft 3 · Viewing it")).toBeInTheDocument();
  expect(screen.getByText(/Viewing the published draft/)).toBeInTheDocument();
});

it("focuses the parent control for indexed route and approver diagnostics", async () => {
  const snapshot = {
    ...initial,
    graph: workflowGraphSchema.parse({
      schemaVersion: 1,
      kind: "graph",
      entryNodeId: "triage",
      nodes: [
        { id: "triage", kind: "route", agentPromptRevisionId: missingPrompt },
        { id: "approve", kind: "human-gate", anyoneCanApprove: false, approverMemberIds: [id(55)] },
      ],
      edges: [{ id: "send", kind: "route", from: "triage", to: "approve" }],
      grants: [],
      routePolicy: {
        maxNodeVisits: 5,
        maxLoopTraversals: 0,
        nodes: {
          triage: {
            minimumConfidence: 0.5,
            allowedDestinationIds: ["approve"],
            fallback: { kind: "clarification" },
          },
        },
      },
    }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        {
          error: "Resolve the workflow diagnostics.",
          diagnostics: [
            {
              path: ["routePolicy", "nodes", "triage", "allowedDestinationIds", 0],
              message: "Choose a separate route.",
            },
            { path: ["nodes", 1, "approverMemberIds", 0], message: "Choose an active member." },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  openEditor(snapshot);
  fireEvent.change(screen.getByRole("spinbutton", { name: "Minimum confidence" }), {
    target: { value: "0.7" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  const memberDiagnostic = await screen.findByRole("button", { name: /Choose an active member/ });
  const destinations = screen.getByRole("group", { name: "Allowed route destinations" });
  expect(destinations).toHaveFocus();
  expect(destinations).toHaveAccessibleDescription("Choose a separate route.");
  fireEvent.click(memberDiagnostic);
  const members = screen.getByRole("group", { name: "Required approvers" });
  expect(members).toHaveFocus();
  expect(members).toHaveAccessibleDescription(/Choose an active member/);
  expect(members).toHaveAttribute("aria-invalid", "true");
});

it("keeps filtered and unavailable approvers selected until removed and saves IDs in option order", async () => {
  const alpha = { id: id(61), label: "Alpha Example" };
  const bravo = { id: id(62), label: "Bravo Example" };
  const charlie = { id: id(63), label: "Charlie Example" };
  const delta = { id: id(64), label: "Delta Example" };
  const unavailable = id(65);
  const snapshot = {
    ...initial,
    graph: workflowGraphSchema.parse({
      schemaVersion: 1,
      kind: "graph",
      entryNodeId: "approve",
      nodes: [
        {
          id: "approve",
          kind: "human-gate",
          anyoneCanApprove: true,
          approverMemberIds: [charlie.id, unavailable, alpha.id],
        },
      ],
      edges: [],
      grants: [],
    }),
  };
  const save = Promise.withResolvers<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>(() => save.promise);
  vi.stubGlobal("fetch", fetch);
  openEditor(snapshot, {
    ...choices,
    approvers: [alpha, bravo, charlie, delta],
    nextCursors: { ...choices.nextCursors, approvers: promptCursor },
  });

  const group = { name: "Required approvers" };
  expect(screen.queryByRole("group", group)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "Any eligible member can approve" }));
  const members = screen.getByRole("group", group);
  const member = (name: string) => within(members).getByRole("checkbox", { name });
  const filter = within(members).getByRole("searchbox", { name: "Filter required approvers" });
  fireEvent.change(filter, { target: { value: "  BrAVO  exa " } });
  expect(within(members).queryByRole("checkbox", { name: delta.label })).not.toBeInTheDocument();
  expect(member(alpha.label)).toBeChecked();
  expect(member(charlie.label)).toBeChecked();

  const missing = member("Unavailable — uncheck to remove");
  expect(missing).toBeChecked();
  expect(missing).toHaveAttribute("value", unavailable);
  fireEvent.click(member(bravo.label));
  expect(missing).toBeChecked();
  missing.focus();
  fireEvent.click(missing);
  expect(missing).not.toBeInTheDocument();
  expect(members).toHaveFocus();

  const filtered = member(alpha.label);
  filtered.focus();
  fireEvent.click(filtered);
  expect(filtered).not.toBeInTheDocument();
  expect(members).toHaveFocus();
  fireEvent.change(filter, { target: { value: "no match" } });
  expect(within(members).getByRole("status")).toHaveTextContent(
    "No loaded choices match. Load more to continue searching.",
  );
  expect(screen.getByRole("button", { name: "Load more approvers" })).toBeEnabled();
  expect(member(bravo.label)).toBeChecked();
  expect(member(charlie.label)).toBeChecked();

  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(member(bravo.label)).toBeDisabled();
  expect(member(charlie.label)).toBeDisabled();
  expect(filter).toBeDisabled();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    action: "save",
    graph: {
      nodes: [
        {
          id: "approve",
          kind: "human-gate",
          anyoneCanApprove: false,
          approverMemberIds: [bravo.id, charlie.id],
        },
      ],
    },
  });
  save.resolve(Response.json({ error: "Draft not saved." }, { status: 422 }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t change this workflow.");
  expect(member(bravo.label)).toBeEnabled();
});

it("keeps keyboard focus on the transitions after removing one", () => {
  openEditor({
    ...initial,
    graph: workflowGraphSchema.parse({
      schemaVersion: 1,
      kind: "graph",
      entryNodeId: "prepare",
      nodes: [
        { id: "prepare", kind: "deterministic", operation: "checkpoint" },
        { id: "verify", kind: "deterministic", operation: "policy" },
      ],
      edges: [
        { id: "first", kind: "next", from: "prepare", to: "verify" },
        { id: "second", kind: "next", from: "verify", to: "prepare" },
      ],
      grants: [],
    }),
  });
  const transitions = () => within(screen.getByRole("list", { name: "Workflow transitions" }));
  fireEvent.click(transitions().getByRole("button", { name: /^Execution policy → Checkpoint/ }));
  const remove = screen.getByRole("button", { name: "Remove transition" });
  remove.focus();
  fireEvent.click(remove);
  const survivor = transitions().getByRole("button", { name: /^Checkpoint → Execution policy/ });
  expect(survivor).toHaveFocus();
  expect(survivor).toHaveAttribute("aria-expanded", "true");

  fireEvent.click(screen.getByRole("button", { name: "Remove transition" }));
  expect(screen.queryByRole("list", { name: "Workflow transitions" })).toBeNull();
  expect(screen.getByRole("button", { name: "Add transition" })).toHaveFocus();
});
