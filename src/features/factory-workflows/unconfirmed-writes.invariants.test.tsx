// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import {
  answerUnconfirmed,
  unconfirmedReplies,
} from "@/features/factory-definition/editor-requests.fixtures";
import { workflowDraftGraphSchema } from "@/lib/factory-definitions/workflow-schema";
import {
  type WorkflowAuthoringCommand,
  type WorkflowAuthoringSnapshot,
} from "@/lib/factory-workflows/authoring-contracts";

import { CreateWorkflowDialog } from "./create-workflow-form";
import { WorkflowEditor } from "./workflow-editor";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const id = (n: number) => `65520000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const digest = "a".repeat(64);
const baseDefinition = { activationId: id(1), digest, revisionId: id(2) };
const initial: WorkflowAuthoringSnapshot = {
  activationId: null,
  baseDefinition,
  displayName: "Release",
  draftBaseDefinition: baseDefinition,
  draftDigest: digest,
  draftId: id(4),
  graph: workflowDraftGraphSchema.parse({
    edges: [],
    entryNodeId: "build",
    grants: [],
    kind: "graph",
    nodes: [{ agentPromptRevisionId: id(7), id: "build", kind: "agent" }],
    schemaVersion: 1,
  }),
  publishedDraftId: null,
  publishedGraphRevisionId: null,
  recentDrafts: [],
  selectedDraftBaseDefinition: null,
  selectedDraftDigest: null,
  selectedDraftGraph: null,
  selectedDraftId: null,
  workflowId: id(3),
};

const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  push.mockReset();
});

const createFinding = fc.constantFrom(
  "exact" as const,
  "missing",
  "other name",
  "other template",
  "other workflow",
  "unreadable",
);
const editFinding = fc.constantFrom(
  "exact" as const,
  "no receipt",
  "other action",
  "other digest",
  "other draft",
  "unreadable",
  "unreadable draft",
);

describe("unconfirmed workflow writes", () => {
  // Fix: 8d9f7b58 (#932)
  it("locks a workflow creation the server neither confirmed nor refused, opens it only when a check finds the submitted workflow, and allows another try only when it is missing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("", "scoped-fix"),
        fc.option(unconfirmedReplies, { freq: 1 }),
        fc.uniqueArray(createFinding, { maxLength: 4, minLength: 2 }),
        async (templateId, reply, findings) => {
          push.mockReset();
          const writes: { displayName: string; template?: object; workflowId: string }[] = [];
          let found: (typeof findings)[number] = "missing";
          vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
            if (init?.method === "POST") {
              const command = JSON.parse(init.body as string);
              writes.push(command);
              return reply
                ? answerUnconfirmed(reply)
                : Response.json({ workflow: { ...command, workflowId: id(99) } });
            }
            const { displayName, template, workflowId } = writes[0]!;
            expect(url).toBe(`/api/workflows/${workflowId}`);
            if (found === "missing") return Response.json({ error: "Not found." }, { status: 404 });
            if (found === "unreadable") return Response.json({ error: "Busy." }, { status: 503 });
            return Response.json({
              ...initial,
              displayName: found === "other name" ? "Someone else’s" : displayName,
              template:
                found === "other template" ? { id: "incident-analysis", version: 1 } : template,
              workflowId: found === "other workflow" ? id(98) : workflowId,
            });
          });
          render(
            <PortalRootProvider>
              <CreateWorkflowDialog
                endpoint="/api/workflows"
                factoryId="factory"
                factoryName="Payments"
                prerequisites={{
                  canDraftProductScope: true,
                  hasRequiredEvidence: true,
                  state: "configured",
                }}
                workspaceSlug="acme"
              />
            </PortalRootProvider>,
          );
          try {
            await press("New workflow");
            const name = screen.getByLabelText<HTMLInputElement>("Workflow name");
            fireEvent.change(name, { target: { value: "Hotfix lane" } });
            const choice = screen
              .getAllByRole<HTMLInputElement>("radio")
              .find(({ value }) => value === templateId)!;
            fireEvent.click(choice);
            await press("Create workflow");

            const expectLocked = async () => {
              await act(async () => {
                fireEvent.submit(name.form!);
              });
              expect(writes).toHaveLength(1);
              expect(name.disabled).toBe(true);
              expect(name.value).toBe("Hotfix lane");
              expect(screen.queryByRole("button", { name: "Create workflow" })).toBeNull();
              expect(push).not.toHaveBeenCalled();
            };
            await expectLocked();
            for (found of findings) {
              await press("Check workflow status");
              if (found === "exact") {
                expect(push.mock.calls).toEqual([
                  [`/w/acme/workflows/${writes[0]!.workflowId}?factory=factory`],
                ]);
                return;
              }
              if (found === "missing") {
                await press("Create workflow");
                // The retry names the same workflow, so it cannot create a second one.
                expect(writes).toEqual([writes[0], writes[0]]);
                return;
              }
              await expectLocked();
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 12 },
    );
  });

  // Fix: 8d9f7b58 (#932)
  it("sends no second workflow save or publish, whatever the checks find, until one finds the receipt and the draft it names", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("save" as const, "publish"),
        fc.option(unconfirmedReplies, { freq: 1 }),
        fc.uniqueArray(editFinding, { maxLength: 4, minLength: 3 }),
        async (action, reply, findings) => {
          window.sessionStorage.clear();
          const writes: WorkflowAuthoringCommand[] = [];
          let found: (typeof findings)[number] = "no receipt";
          const receipt = {
            draftId: action === "save" ? id(20) : id(4),
            digest,
            created: true,
            ...(action === "publish" ? { activationId: id(21), graphRevisionId: id(22) } : {}),
          };
          vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
            if (init?.method === "POST" && url === "/api/workflow") {
              writes.push(JSON.parse(init.body as string));
              return reply
                ? answerUnconfirmed(reply)
                : Response.json({ action: "deleted", receipt });
            }
            if (init?.method === "POST") {
              expect(JSON.parse(init.body as string)).toEqual({
                action: "check-receipt",
                command: writes[0],
              });
              if (found === "unreadable") return Response.json({ error: "Busy." }, { status: 503 });
              if (found === "no receipt") return Response.json({ result: null });
              return Response.json({
                result:
                  found === "other action"
                    ? {
                        action: action === "save" ? "publish" : "save",
                        receipt: {
                          created: true,
                          digest,
                          draftId: receipt.draftId,
                          ...(action === "save"
                            ? { activationId: id(21), graphRevisionId: id(22) }
                            : {}),
                        },
                      }
                    : { action, receipt },
              });
            }
            if (found === "unreadable draft") return new Response(null, { status: 502 });
            const command = writes[0]!;
            const graph = command.action === "save" ? command.graph : initial.graph;
            const draftId = found === "other draft" ? id(77) : receipt.draftId;
            return Response.json({
              ...initial,
              activationId: action === "publish" ? id(21) : null,
              draftId,
              graph,
              selectedDraftBaseDefinition: baseDefinition,
              selectedDraftDigest: found === "other digest" ? "b".repeat(64) : digest,
              selectedDraftGraph: graph,
              selectedDraftId: draftId,
            });
          });
          render(
            <PortalRootProvider>
              <WorkflowEditor
                canOpenPipeline
                choices={{
                  approvers: [],
                  grant: { id: id(5), version: 1 },
                  nextCursors: { approvers: null, profiles: null, prompts: null, writers: null },
                  profiles: [],
                  prompts: [],
                  writers: [],
                }}
                endpoint="/api/workflow"
                factoryId="factory"
                initial={initial}
                recoveryOwner={id(31)}
                workspaceSlug="acme"
              />
            </PortalRootProvider>,
          );
          try {
            const steps = () =>
              screen.getByRole("list", { name: "Workflow steps" }).childElementCount;
            if (action === "save") await press("Add step");
            const drawn = steps();
            await press(action === "save" ? "Save draft" : "Publish draft");

            const done = action === "save" ? "Draft saved." : "Workflow published.";
            const expectLocked = () => {
              expect(writes).toHaveLength(1);
              for (const name of ["Save draft", "Publish draft"])
                expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
              expect(steps()).toBe(drawn);
              expect(screen.queryByText(done)).toBeNull();
            };
            expectLocked();
            // A receipt that was seen once stays seen; later checks only read its draft again.
            let received = false;
            for (found of findings) {
              await press("Check change status");
              received ||= !["no receipt", "other action", "unreadable"].includes(found);
              if (
                received &&
                !["other digest", "other draft", "unreadable draft"].includes(found)
              ) {
                expect(screen.getByText(done)).toBeTruthy();
                expect(screen.queryByRole("button", { name: "Check change status" })).toBeNull();
                expect(writes).toHaveLength(1);
                return;
              }
              expectLocked();
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 12 },
    );
  });
});
