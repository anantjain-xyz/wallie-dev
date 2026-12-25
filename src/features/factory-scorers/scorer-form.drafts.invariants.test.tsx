// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import {
  answerUnconfirmed,
  unconfirmedReplies,
} from "@/features/factory-definition/editor-requests.fixtures";
import type { FactoryScorerDefinition } from "@/lib/factory-scorers/contracts";

import { ScorerForm } from "./scorer-form";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const id = (n: number) => `9f300000-0000-4000-8000-00000000000${n}`;
const props = {
  factoryId: id(2),
  factoryLabel: "Invoices",
  workspaceId: id(1),
  workspaceSlug: "acme",
};
const original: FactoryScorerDefinition = {
  requiredEvidence: ["code_diff"],
  rubric: "Does the diff cover the acceptance criteria?",
  schemaVersion: 1,
  scoring: { kind: "boolean", passValue: true },
};
const revise = {
  definition: original,
  expectedRevisionNumber: 1,
  kind: "revise",
  scorerId: id(3),
} as const;

function choose(field: string, option: string) {
  fireEvent.click(screen.getByLabelText(field));
  fireEvent.click(screen.getByRole("option", { name: option }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
});

const NUMBERS = ["Minimum score", "Maximum score", "Pass threshold", "Fail threshold"];
const SCALES = {
  Boolean: { choice: "Passing value", numbers: [], options: ["True", "False"] },
  Numeric: { choice: "Better score", numbers: NUMBERS, options: ["Higher", "Lower"] },
};
const numberStep = fc.record({
  field: fc.constantFrom(...NUMBERS),
  type: fc.constant("number" as const),
  value: fc.integer({ max: 9, min: -9 }).map(String),
});
const draftStep = fc.oneof(
  { arbitrary: fc.record({ type: fc.constant("switch" as const) }), weight: 2 },
  { arbitrary: fc.record({ option: fc.nat(1), type: fc.constant("choose" as const) }), weight: 1 },
  { arbitrary: numberStep, weight: 2 },
  { arbitrary: fc.record({ type: fc.constant("rerender" as const) }), weight: 1 },
);

/** What a later read of the scorer can find instead of the submitted revision. */
const CANDIDATES = {
  exact: {},
  "other evidence": { definition: { requiredEvidence: ["artifact"] } },
  "other number": { revision_number: 7 },
  "other rubric": { definition: { rubric: "Is it tidy?" } },
  "other scorer": { scorer_id: id(8) },
  "other scoring": { definition: { scoring: { kind: "boolean", passValue: false } } },
} as const;
const finding = fc.constantFrom(
  "exact" as const,
  "other evidence",
  "other number",
  "other rubric",
  "other scorer",
  "other scoring",
  "nothing",
  "unreadable",
);

describe("scorer form draft invariants", () => {
  // Fix: 5a20a509 (#829)
  it("shows the values last entered for a scale when the form returns to it, in any order of edits, scale switches and rerenders", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.array(draftStep, { maxLength: 6, minLength: 1 }),
        numberStep,
        (create, steps, lastNumber) => {
          const draft = () => (create ? ({ kind: "create" } as const) : { ...revise });
          const page = render(<ScorerForm {...props} draft={draft()} />, {
            wrapper: PortalRootProvider,
          });
          let scale = "Boolean" as keyof typeof SCALES;
          const entered: Record<string, string> = {
            "Better score": "Higher",
            "Passing value": "True",
            ...Object.fromEntries(NUMBERS.map((field) => [field, ""])),
          };
          const expectEntered = () => {
            const { choice, numbers } = SCALES[scale];
            expect(screen.getByLabelText(choice).textContent).toBe(entered[choice]);
            for (const field of numbers)
              expect(screen.getByLabelText(field)).toHaveProperty("value", entered[field]);
          };
          const enter = ({ field, value }: { field: string; value: string }) => {
            entered[field] = value;
            fireEvent.change(screen.getByLabelText(field), { target: { value } });
          };
          const flip = () => {
            scale = scale === "Boolean" ? "Numeric" : "Boolean";
            choose("Score scale", scale);
            expectEntered();
          };
          try {
            for (const step of steps) {
              const { choice, options } = SCALES[scale];
              if (step.type === "switch") flip();
              else if (step.type === "rerender")
                page.rerender(<ScorerForm {...props} draft={draft()} />);
              else if (step.type === "choose") {
                entered[choice] = options[step.option]!;
                choose(choice, options[step.option]!);
              } else if (scale === "Numeric") enter(step);
              expectEntered();
            }
            // Leave and return to each scale after choosing what the form did not open with.
            for (let visited = 0; visited < Object.keys(SCALES).length; visited += 1) {
              const { choice, options } = SCALES[scale];
              entered[choice] = options[1]!;
              choose(choice, options[1]!);
              if (scale === "Numeric") enter(lastNumber);
              flip();
            }
            flip();
            flip();
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 10 },
    );
  });

  // Fix: 8d9f7b58 (#932)
  it("locks a scorer save the server neither confirmed nor refused, and reports it saved only when a check finds the submitted scorer, number and definition", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.option(unconfirmedReplies, { freq: 2 }),
        fc.array(finding, { maxLength: 2, minLength: 1 }),
        async (create, reply, findings) => {
          const number = create ? 1 : 2;
          const revision = {
            created_at: "2026-11-19T23:00:00Z",
            definition: { ...original, rubric: "Is every criterion covered?" },
            id: id(4),
            revision_number: number,
            scorer_id: id(3),
          };
          const writes: unknown[] = [];
          let found: (typeof findings)[number] = "nothing";
          vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
            if (init?.method === "POST") {
              writes.push(JSON.parse(init.body as string));
              if (reply) return answerUnconfirmed(reply);
              // Well formed, but for a revision this form did not submit.
              return Response.json({ revision: { ...revision, revision_number: number + 1 } });
            }
            if (found === "unreadable") return Response.json({ error: "Busy." }, { status: 503 });
            if (url.includes("?slug="))
              return Response.json({
                scorers: [{ id: id(3), name: "Coverage", slug: "coverage" }],
              });
            if (found === "nothing") return Response.json({ revision: null });
            const change: { definition?: object; [field: string]: unknown } = CANDIDATES[found];
            return Response.json({
              revision: {
                ...revision,
                ...change,
                definition: { ...revision.definition, ...change.definition },
              },
            });
          });
          render(<ScorerForm {...props} draft={create ? { kind: "create" } : revise} />, {
            wrapper: PortalRootProvider,
          });
          try {
            if (create) {
              for (const [field, value] of [
                ["Scorer name", "Coverage"],
                ["Identifier", "coverage"],
              ])
                fireEvent.change(screen.getByLabelText(field!), { target: { value } });
              fireEvent.click(screen.getByRole("checkbox", { name: "Code diff" }));
            }
            const rubric = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Rubric" });
            fireEvent.change(rubric, { target: { value: revision.definition.rubric } });
            const save = screen.getByRole("button", {
              name: create ? "Create scorer" : "Save revision",
            });
            const expectLocked = async () => {
              await act(async () => {
                fireEvent.click(save);
                fireEvent.submit(rubric.form!);
              });
              expect(writes).toEqual([
                expect.objectContaining({ definition: revision.definition }),
              ]);
              expect(rubric.matches(":disabled")).toBe(true);
              expect(rubric.value).toBe(revision.definition.rubric);
              expect(push).not.toHaveBeenCalled();
            };
            await act(async () => {
              fireEvent.click(save);
            });
            await expectLocked();
            expect(document.body.textContent).toContain("Couldn’t confirm the saved revision.");

            for (found of findings) {
              await act(async () => {
                fireEvent.click(screen.getByRole("button", { name: "Check saved rubric" }));
              });
              await expectLocked();
              const matching = screen.queryByRole("link", { name: /^View matching revision/ });
              expect(matching !== null).toBe(found === "exact");
              expect(document.body.textContent!.includes("matches what you submitted")).toBe(
                found === "exact",
              );
              if (matching) return;
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
