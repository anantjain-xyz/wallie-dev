// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FactoryLinearStageRouting } from "./factory-linear-stage-routing";

vi.mock("@/components/ui/select", () => ({
  SelectField: ({
    label,
    onValueChange,
    options,
    value,
  }: {
    label: string;
    onValueChange: (value: string) => void;
    options: { label: string; value: string }[];
    value: string;
  }) => (
    <select
      aria-label={label}
      onChange={(event) => onValueChange(event.target.value)}
      value={value}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Stage = { id: string; name: string; slug: string };
/** Successive published pipelines: stages keep their ID while they are renamed, moved or removed. */
const pipelines = fc.array(
  fc
    .uniqueArray(fc.nat({ max: 4 }), { maxLength: 4, minLength: 2 })
    .chain((ids) =>
      fc.tuple(...ids.map((id) => fc.constantFrom("a", "b").map((name) => ({ id, name })))),
    )
    .map((stages) =>
      stages.map(
        ({ id, name }): Stage => ({
          id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
          name: `Stage ${id}${name}`,
          slug: `stage-${id}-${name}`,
        }),
      ),
    ),
  { maxLength: 4, minLength: 2 },
);
const settle = () => act(() => new Promise(setImmediate));
const offered = (label: string) =>
  [...screen.getByLabelText<HTMLSelectElement>(label).options]
    .filter(({ text }) => text !== "Saved stage unavailable" && !text.startsWith("Manual merge"))
    .map(({ text, value }) => ({ name: text, slug: value }));

describe("the Linear stage routing of a factory", () => {
  // Fix: 2e7ea5eb (#302)
  it("offers exactly the stages of the latest published pipeline each time it opens, and again after a refused save is reloaded", async () => {
    await fc.assert(
      fc.asyncProperty(
        pipelines,
        fc.array(fc.boolean(), { maxLength: 4, minLength: 4 }),
        async (versions, reopens) => {
          let published = 0;
          const revision = () => `10000000-0000-4000-8000-${String(published).padStart(12, "0")}`;
          // A browser cache answers a repeated read unless the request bypasses it.
          const cache = new Map<string, string>();
          vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
            if (init.method === "PUT") {
              const { expectedFactoryRevisionId } = JSON.parse(init.body as string);
              if (expectedFactoryRevisionId === revision()) throw new Error("not refused");
              const error =
                "The published pipeline changed. Reload the routing options before saving.";
              return Response.json({ error }, { status: 409 });
            }
            const stages = versions[published]!;
            const body = JSON.stringify({
              canManage: true,
              revisionId: revision(),
              routing: {
                landStageId: null,
                landStageSlug: null,
                reworkStageId: stages[0]!.id,
                reworkStageSlug: stages[0]!.slug,
              },
              stages,
            });
            const bypasses = init.cache === "no-store" || init.cache === "reload";
            const answer = (!bypasses && cache.get(url)) || body;
            if (init.cache !== "no-store") cache.set(url, answer);
            return new Response(answer);
          });
          const open = async () => {
            cleanup();
            render(
              <FactoryLinearStageRouting
                factoryId="factory"
                factoryName="Core"
                workspaceId="workspace"
              />,
            );
            await settle();
          };
          const expectCurrent = () => {
            const stages = versions[published]!.map(({ name, slug }) => ({ name, slug }));
            expect(offered("Rework stage")).toEqual(stages);
            expect(offered("Stage for automated landing")).toEqual(stages);
          };
          await open();
          expectCurrent();
          for (const reopen of reopens.slice(0, versions.length - 1)) {
            const before = versions[published]!;
            published += 1;
            if (reopen) await open();
            else {
              fireEvent.change(screen.getByLabelText("Rework stage"), {
                target: { value: before[1]!.slug },
              });
              fireEvent.click(screen.getByRole("button", { name: "Save stage routing" }));
              await settle();
              fireEvent.click(screen.getByRole("button", { name: "Reload routing options" }));
              await settle();
            }
            expectCurrent();
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
