// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { workflowGraphSchema } from "@/lib/factory-definitions/workflow-schema";
import type {
  WorkflowAuthoringSnapshot,
  WorkflowEditorCatalog,
} from "@/lib/factory-workflows/authoring-contracts";

import { WorkflowEditor } from "./workflow-editor";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const id = (value: number) => `65520000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const digest = "a".repeat(64);
const baseDefinition = { activationId: id(1), revisionId: id(2), digest };
const saved: WorkflowAuthoringSnapshot = {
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
    entryNodeId: "triage",
    nodes: [
      { id: "triage", kind: "route", agentPromptRevisionId: id(7) },
      { id: "check", kind: "deterministic", operation: "checkpoint" },
    ],
    edges: [
      { id: "send", kind: "route", from: "triage", to: "check" },
      { id: "again", kind: "loop", from: "check", to: "triage", maxTraversals: 1 },
    ],
    grants: [],
    routePolicy: {
      maxNodeVisits: 5,
      maxLoopTraversals: 1,
      nodes: {
        triage: {
          minimumConfidence: 0.5,
          allowedDestinationIds: ["check"],
          fallback: { kind: "clarification" },
        },
      },
    },
  }),
  recentDrafts: [{ id: id(4), revision: 1 }],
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
  nextCursors: { writers: null, prompts: null, approvers: null, profiles: null },
};

function openEditor(snapshot = saved, editorChoices = choices) {
  cleanup();
  window.sessionStorage.clear();
  render(
    <PortalRootProvider>
      <WorkflowEditor
        initial={snapshot}
        choices={editorChoices}
        workspaceSlug="acme"
        factoryId={id(6)}
        canOpenPipeline
        endpoint="/api/factory-workflow"
        recoveryOwner={id(31)}
      />
    </PortalRootProvider>,
  );
}

/** Whether the editor asked before leaving; answers "Keep editing" if it did. */
function askedToLeave() {
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]');
  if (!dialog) return false;
  expect(dialog.textContent).toContain("Leave this workflow?");
  fireEvent.click(within(dialog).getByText("Keep editing"));
  return true;
}

/** Whether closing the tab, following a link in the app and going back are held back. */
function heldBack() {
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  const link = document.createElement("a");
  link.href = "/w/acme/inbox";
  let click = false;
  link.addEventListener("click", (event) => {
    click = event.defaultPrevented;
    event.preventDefault();
  });
  document.body.append(link);
  fireEvent.click(link);
  link.remove();
  const linkAsked = askedToLeave();
  // jsdom has no Navigation API: this is the event a browser sends for Back within the app.
  const back = Object.assign(new Event("navigate", { cancelable: true }), {
    navigationType: "traverse",
    destination: { key: "previous", url: link.href, sameDocument: true },
  });
  act(() => void history.dispatchEvent(back));
  return {
    unload: unload.defaultPrevented,
    link: click,
    linkAsked,
    back: back.defaultPrevented,
    backAsked: askedToLeave(),
  };
}
const guarded = (dirty: boolean) => ({
  unload: dirty,
  link: dirty,
  linkAsked: dirty,
  back: dirty,
  backAsked: dirty,
});

const history = new EventTarget();
beforeEach(() => vi.stubGlobal("navigation", history));
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("leaving the workflow editor", () => {
  const fields = [
    ["Step ID", ["triage", "triage-2", "sort"]],
    ["Minimum confidence", ["0.5", "0.7", "1"]],
    ["Maximum workflow visits", ["5", "6", "9"]],
    ["Use approved factory grant · Version 1", [false, true]],
  ] as const;
  const edit = fc
    .nat(fields.length - 1)
    .chain((field) =>
      fc.record({ field: fc.constant(field), value: fc.nat(fields[field]![1].length - 1) }),
    );

  // Fix: 25b8f730 (#818)
  it("asks before leaving or reloading exactly while the graph differs from the saved draft, so undoing an edit clears it", () => {
    fc.assert(
      fc.property(fc.array(edit, { minLength: 1, maxLength: 4 }), fc.boolean(), (edits, undo) => {
        const fetch = vi.fn(() => new Promise(() => undefined));
        vi.stubGlobal("fetch", fetch);
        openEditor();
        expect(heldBack()).toEqual(guarded(false));

        const current = fields.map(() => 0);
        const undoing = undo ? fields.map((_, field) => ({ field, value: 0 })) : [];
        for (const { field, value } of [...edits, ...undoing]) {
          const [label, values] = fields[field]!;
          const control = screen.getByLabelText(label);
          const next = values[value]!;
          if (typeof next === "string") fireEvent.change(control, { target: { value: next } });
          else if (value !== current[field]) fireEvent.click(control);
          current[field] = value;
          expect({ current, held: heldBack() }).toEqual({
            current,
            held: guarded(current.some((position) => position !== 0)),
          });
        }

        const dirty = current.some((position) => position !== 0);
        fireEvent.click(screen.getByRole("button", { name: "Load latest draft" }));
        const reload = screen.queryByRole("alertdialog", { name: "Load the latest draft?" });
        expect({ asked: reload !== null, loading: fetch.mock.calls.length > 0 }).toEqual({
          asked: dirty,
          loading: !dirty,
        });
      }),
      { examples: [[[{ field: 0, value: 1 }], false]], numRuns: 6 },
    );
  });

  // Fix: 25b8f730 (#818)
  it("asks before leaving exactly while a template role is chosen but not applied", () => {
    const prompt = { id: id(8), label: "Reviewer" };
    const profile = {
      id: id(9),
      digest,
      label: "Builder",
      templateRole: { promptRevisionId: prompt.id, canRunForeman: true },
    };
    const pickers = [
      ["Foreman profile", profile.id],
      ["Implementation profile", profile.id],
      ["Support profile", profile.id],
      ["Reviewer prompt revision", prompt.id],
    ] as const;
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat(pickers.length - 1), fc.boolean()), {
          minLength: 1,
          maxLength: 5,
        }),
        (picks) => {
          openEditor(
            {
              ...saved,
              template: { id: "product-delivery", version: 1 },
              graph: null,
              draftId: null,
              draftDigest: null,
              draftBaseDefinition: null,
            },
            {
              ...choices,
              prompts: [prompt],
              profiles: [profile],
              templateSource: {
                label: "Specification",
                anyoneCanApprove: true,
                approverMemberIds: [],
                hasRequiredEvidence: true,
                canDraftProductScope: true,
              },
            },
          );
          expect(heldBack()).toEqual(guarded(false));
          const chosen = new Set<number>();
          for (const [picker, choose] of picks) {
            const [name, value] = pickers[picker]!;
            fireEvent.click(screen.getByLabelText(name));
            const option = [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(
              (item) => item.getAttribute("data-value") === (choose ? value : ""),
            );
            fireEvent.click(option!);
            if (choose) chosen.add(picker);
            else chosen.delete(picker);
            expect({ chosen: [...chosen], held: heldBack() }).toEqual({
              chosen: [...chosen],
              held: guarded(chosen.size > 0),
            });
          }
        },
      ),
      { examples: [[[[0, true]]]], numRuns: 6 },
    );
  });
});

describe("a refused publish", () => {
  // Fix: c604344f (#957)
  it("shows the server's reason for every 422 without field diagnostics and leaves the saved draft open", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.string({ minLength: 1, maxLength: 80 }).filter((text) => text.trim() !== ""),
          fc.constantFrom(
            'Workflow step "work.join" requires its source to pin a delivery policy.',
            "The primary execution grant expired.",
          ),
        ),
        fc.constantFrom({}, { diagnostics: [] }, { code: "WF001" }),
        async (error, extra) => {
          vi.stubGlobal(
            "fetch",
            vi.fn(async () => Response.json({ error, ...extra }, { status: 422 })),
          );
          openEditor();
          fireEvent.click(screen.getByRole("button", { name: "Publish draft 1" }));
          expect((await screen.findByRole("alert")).textContent).toBe(error);
          expect(screen.getByRole("textbox", { name: "Step ID" })).toHaveValue("triage");
          expect(screen.getByRole("button", { name: "Publish draft 1" })).toBeEnabled();
          expect(heldBack()).toEqual(guarded(false));
        },
      ),
      { numRuns: 12 },
    );
  });
});

describe("headers in the workflow editor", () => {
  // Fix: 6f654867 (#961)
  it("gives the section titles, the group titles beside each other in Access & limits, and the open and close headers each one type size, weight, padding and height", () => {
    const style = (element: Element) =>
      [...element.classList]
        .filter((name) => /^(?:[a-z-]+:)*(?:text-|type-|font-|leading-|p[xy]?-|min-h-)/.test(name))
        .sort()
        .join(" ");
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.nat(3), (limits, delegation, steps) => {
        const graph = workflowGraphSchema.parse({
          ...saved.graph,
          nodes: [
            ...saved.graph!.nodes,
            ...Array.from({ length: steps }, (_, index) => ({
              id: `extra-${index}`,
              kind: "join",
            })),
          ],
          ...(limits ? {} : { routePolicy: undefined }),
          ...(delegation
            ? {
                delegationPolicy: {
                  maxChildren: 1,
                  maxConcurrentChildren: 1,
                  maxAttempts: 1,
                  maxTotalTokens: 1000,
                  maxCostUsd: 1,
                  maxTokensPerAttempt: 1000,
                  maxCostUsdPerAttempt: 1,
                  targets: {},
                },
              }
            : {}),
        });
        openEditor({ ...saved, graph });
        const access = within(screen.getByRole("region", { name: "Access & limits" }));
        const groups = {
          sections: screen.getAllByRole("heading", { level: 2 }),
          limits: access.getAllByRole("heading", { level: 3 }),
          rows: screen
            .getAllByRole("heading", { level: 3 })
            .flatMap((heading) => [...heading.querySelectorAll("button[aria-expanded]")]),
        };
        expect(groups.limits.map(({ textContent }) => textContent)).toEqual([
          "Execution grant",
          "Workflow limits",
          "Delegation limits",
        ]);
        expect(groups.rows).toHaveLength(graph.nodes.length + graph.edges.length);
        for (const headers of Object.values(groups)) {
          expect(headers.length).toBeGreaterThan(1);
          expect(headers.map((header) => [header.textContent, style(header)])).toEqual(
            headers.map((header) => [header.textContent, style(headers[0]!)]),
          );
        }
      }),
      { numRuns: 8 },
    );
  });
});
