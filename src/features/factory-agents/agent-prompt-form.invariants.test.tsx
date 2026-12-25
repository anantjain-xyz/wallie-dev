// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentPromptForm } from "./agent-prompt-form";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ pushToast: vi.fn() }) }));

const scope = {
  workspaceId: "55200000-0000-4000-8000-000000000001",
  factoryId: "55200000-0000-4000-8000-000000000002",
  workspaceSlug: "release",
};
const agentId = "55200000-0000-4000-8000-000000000003";
const revision = (number: number) => ({
  id: `55200000-0000-4000-8000-${String(number).padStart(12, "0")}`,
  agent_id: agentId,
  revision_number: number,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const promptField = () => screen.getByRole("textbox", { name: "Implementation prompt" });
async function press(target: HTMLElement | null) {
  if (!target) throw new Error("The control is missing");
  await act(async () => {
    fireEvent.click(target);
  });
}
/** Submits the form itself, whether or not the page offers an enabled button. */
async function submitForm() {
  const form = promptField().closest("form");
  if (!form) throw new Error("The form is missing");
  await act(async () => {
    fireEvent.submit(form);
  });
}

describe("a prompt draft after another person saved a revision", () => {
  // How the newer revision reaches the form; a page refresh can also come before any save.
  const arrivals = [
    "load after conflict",
    "refresh after conflict",
    "refresh before save",
  ] as const;
  const text = fc.oneof(
    fc.constantFrom("My draft\n  with formatting", "Überprüfe 👩‍💻 {{session.title}}"),
    fc.string({ minLength: 1, maxLength: 40 }).filter((value) => !/[\r\0]/.test(value)),
  );
  const conflicts = fc.array(
    fc.record({
      newer: fc.integer({ min: 1, max: 4 }),
      theirs: text,
      failedLoads: fc.nat(1),
      arrival: fc.constantFrom(...arrivals),
    }),
    { minLength: 1, maxLength: 3 },
  );

  // Fix: b314dfbd (#820)
  it("keeps its exact text, and is sent only from the newer revision once its author chose that as the base", async () => {
    await fc.assert(
      fc.asyncProperty(
        text,
        conflicts,
        fc.integer({ min: 1, max: 500 }),
        async (words, steps, start) => {
          cleanup();
          const draft = `Draft: ${words}`;
          const posts: unknown[] = [];
          const saves: Response[] = [];
          const loads: Response[] = [];
          vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init?: RequestInit) => {
              if (init?.method === "POST") posts.push(JSON.parse(String(init.body)));
              const next = (init?.method === "POST" ? saves : loads).shift();
              if (!next) throw new Error("Unexpected request");
              return next;
            }),
          );
          const element = (number: number, prompt: string) => (
            <AgentPromptForm
              {...scope}
              form={{ kind: "revise", agentId, revision: number, prompt }}
            />
          );
          const view = render(element(start, "Starting prompt"));
          fireEvent.change(promptField(), { target: { value: draft } });

          let base = start;
          const sent: unknown[] = [];
          for (const step of steps) {
            const latest = base + step.newer;
            if (step.arrival !== "refresh before save") {
              saves.push(
                Response.json({ error: "Stale", code: "stale_revision" }, { status: 409 }),
              );
              await press(button("Save prompt revision"));
              sent.push({ expectedRevisionNumber: base, promptMd: draft });
              await submitForm();
              expect(posts).toEqual(sent);
              expect(promptField()).toHaveValue(draft);
              for (let failure = 0; failure < step.failedLoads; failure += 1) {
                loads.push(Response.json({ error: "Unavailable" }, { status: 503 }));
                await press(button("Load latest revision"));
                expect(promptField()).toHaveValue(draft);
              }
            }
            if (step.arrival !== "load after conflict") view.rerender(element(latest, step.theirs));
            else {
              loads.push(
                Response.json({ revisions: [{ ...revision(latest), prompt_md: step.theirs }] }),
              );
              await press(button("Load latest revision"));
            }
            await submitForm();
            expect(posts).toEqual(sent);
            expect(promptField()).toHaveValue(draft);
            await press(button(`Keep my edits and use revision ${latest} as the base`));
            expect(promptField()).toHaveValue(draft);
            base = latest;
          }
          saves.push(Response.json({ revision: revision(base + 1) }, { status: 201 }));
          await press(button("Save prompt revision"));
          expect(posts).toEqual([...sent, { expectedRevisionNumber: base, promptMd: draft }]);
          view.unmount();
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe("the identifier a new agent is created with", () => {
  const inUse = { status: 409, body: { error: "In use.", code: "identifier_in_use" } };
  const outcomes = {
    "in use": inUse,
    "other conflict": { status: 409, body: { error: "Factory changed." } },
    "coded conflict": { status: 409, body: { error: "Changed.", code: "authority_changing" } },
    denied: { status: 403, body: { error: "Denied." } },
    invalid: { status: 422, body: { error: "Invalid." } },
    timeout: { status: 504, body: { error: "Outcome unknown." } },
    "conflict without envelope": { status: 409, body: null },
    "unreadable receipt": { status: 201, body: { revision: null } },
    disconnected: null,
  } as const;
  type Outcome = keyof typeof outcomes;
  const names = Object.keys(outcomes) as Outcome[];
  const unknown: Outcome[] = [
    "timeout",
    "conflict without envelope",
    "unreadable receipt",
    "disconnected",
  ];
  const sequences = fc.oneof(
    // A lost response followed by the conflict that the first, saved attempt causes.
    fc.constantFrom(...unknown).map((lost): Outcome[] => [lost, "in use", "in use"]),
    fc.constantFrom(...names).map((first): Outcome[] => [first, "in use"]),
    fc.array(fc.constantFrom(...names), { minLength: 1, maxLength: 6 }),
  );

  // Fix: 8d9f7b58 (#932)
  it("is generated anew only straight after “identifier in use”, never after an attempt with an unknown outcome", async () => {
    await fc.assert(
      fc.asyncProperty(sequences, async (sequence) => {
        cleanup();
        const attempts: { slug: string; outcome: Outcome }[] = [];
        const queue = [...sequence];
        vi.stubGlobal(
          "fetch",
          vi.fn(async (_url: string, init?: RequestInit) => {
            if (init?.method !== "POST") return Response.json({ agents: [] });
            const outcome = queue.shift() ?? "denied";
            attempts.push({ slug: JSON.parse(String(init.body)).slug, outcome });
            const response = outcomes[outcome];
            if (!response) throw new TypeError("Failed to fetch");
            return Response.json(response.body, { status: response.status });
          }),
        );
        const view = render(<AgentPromptForm {...scope} form={{ kind: "create" }} />);
        fireEvent.change(screen.getByLabelText("Agent name"), { target: { value: "Reviewer" } });
        // The author keeps pressing whatever the form offers.
        for (let clicks = 0; queue.length && clicks < 24; clicks += 1) {
          const next = ["Back to edits", "Check saved prompt", "Create agent"]
            .map(button)
            .find((element) => element?.matches(":enabled"));
          await press(next ?? null);
        }
        expect(attempts.map(({ outcome }) => outcome).slice(0, sequence.length)).toEqual(sequence);
        attempts.forEach(({ slug }, index) => {
          const earlier = attempts.slice(0, index);
          if (index === 0 || earlier.some((attempt) => attempt.slug === slug)) return;
          expect(earlier.at(-1)?.outcome).toBe("in use");
          expect(earlier.filter(({ outcome }) => unknown.includes(outcome))).toEqual([]);
        });
        view.unmount();
      }),
      { numRuns: 40 },
    );
  });
});
