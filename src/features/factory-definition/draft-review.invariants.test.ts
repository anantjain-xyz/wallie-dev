import fc from "fast-check";
import { expect, it } from "vitest";

import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";
import { modelRoutingPolicySchema } from "@/lib/model-routing/contracts";

import { planDraftReview, resolveDraftReview, type DraftReviewValue } from "./draft-review";

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stage = (name: string) => ({
  id: id(4),
  slug: "plan",
  name,
  description: "",
  promptTemplateMd: "Plan the session.",
  anyoneCanApprove: true,
  approverMemberIds: [],
});

const routing = (name: string) =>
  modelRoutingPolicySchema.parse({
    version: 2,
    taskClasses: [{ id: id(71), slug: "plan", name }],
    rules: [],
    onUnmatched: { kind: "escalate" },
  });
const document = (number: number) => [{ sourceId: id(number), revisionId: id(number + 1) }];
const tool = (operation: string) => [{ toolRevisionId: id(46), operations: [operation] }];

type Field = { key: string; values: readonly [unknown, unknown, unknown]; agent?: true };
/** Every field of a definition, in the groups the review resolves together, with three values. */
const groups: Record<string, Field[]> = {
  "Operating rules": [{ key: "operatingRulesMd", values: ["", "Mine first.", "Theirs first."] }],
  "Agent model and provider": [
    { key: "provider", agent: true, values: ["codex", "claude-code", "cursor"] },
    { key: "model", agent: true, values: ["gpt-5.5", "gpt-5.6", "gpt-5.4"] },
    { key: "effort", agent: true, values: [null, "high", "low"] },
  ],
  "Concurrency limit": [{ key: "concurrencyLimit", agent: true, values: [undefined, 2, 5] }],
  "Stall timeout": [{ key: "stallTimeoutMs", agent: true, values: [900_000, 600_000, 1_200_000] }],
  "Maximum retries": [{ key: "maxRetries", agent: true, values: [3, 1, 2] }],
  "Sandbox provider": [{ key: "sandboxProvider", values: ["vercel", "e2b", "daytona"] }],
  "Pipeline and workflow": [
    { key: "pipeline", values: [id(2), id(21), id(22)] },
    { key: "pipelineName", values: ["Delivery", "Ship it", "Release"] },
    { key: "stages", values: [[stage("Plan")], [stage("Draft")], [stage("Design")]] },
  ],
  "Repository bindings": [
    { key: "repository", values: [id(3), id(31), id(32)] },
    { key: "writableRepositories", values: [undefined, [id(35)], [id(36)]] },
    { key: "readContextRepositories", values: [undefined, [id(33)], [id(34), id(33)]] },
  ],
  "Execution authority and tool bindings": [
    { key: "credentialBindingId", values: [undefined, id(41), id(42)] },
    { key: "executionPolicy", values: [null, id(43), id(44)] },
    { key: "implementationAgent", values: [undefined, id(45), id(47)] },
    {
      key: "executionGrant",
      values: [undefined, { id: id(48), version: 1 }, { id: id(48), version: 2 }],
    },
    { key: "contextDocuments", values: [undefined, document(53), document(55)] },
    { key: "tools", values: [[], ["read_item"], ["list_items"]] },
    { key: "mcpBindings", values: [undefined, tool("read_item"), tool("list_items")] },
  ],
  "Delivery policy": [{ key: "deliveryPolicy", values: [null, id(51), id(52)] }],
  Skills: [{ key: "skills", values: [[], [id(61)], [id(62), id(61)]] }],
  "Scorer bindings": [{ key: "scorerRevisionIds", values: [undefined, [id(63)], [id(64)]] }],
  "Model routing": [{ key: "modelRouting", values: [undefined, routing("Plan"), routing("Do")] }],
};

type Version = Record<string, number>;
const fields = Object.values(groups).flat();

function definition(version: Version): DraftReviewValue {
  const read = (from: Field[]) =>
    Object.fromEntries(from.map(({ key, values }) => [key, values[version[key]]]));
  const { pipelineName, ...top } = read(fields.filter(({ agent }) => !agent));
  const source = {
    // Scorers are what the second schema version adds.
    schemaVersion: top.scorerRevisionIds ? 2 : 1,
    kind: "serial",
    ...top,
    agent: read(fields.filter(({ agent }) => agent)),
  };
  return {
    // A field without a value is absent, as in a stored definition.
    source: JSON.parse(JSON.stringify(source)) as SerialFactoryDefinition,
    pipelineName: pipelineName as string,
  };
}

const saved = fc.record(
  Object.fromEntries(fields.map(({ key }) => [key, fc.constantFrom(0, 1, 2)])),
);
/** What was done to every field: nothing, or an edit to one of the other two values. */
const edits = fc.record(
  Object.fromEntries(
    fields.map(({ key }) => [
      key,
      fc.oneof(
        { arbitrary: fc.constant(0), weight: 5 },
        { arbitrary: fc.constantFrom(1, 2), weight: 1 },
      ),
    ]),
  ),
);

// Fix: dbeaa30a (#811)
it("keeps the latest value of every field group the editor left alone, and resolves a group both sides changed only by an explicit choice", () => {
  fc.assert(
    fc.property(
      saved,
      edits,
      edits,
      fc.dictionary(
        fc.constantFrom(...Object.keys(groups)),
        fc.constantFrom("mine" as const, "latest" as const),
        { minKeys: 5 },
      ),
      fc.boolean(),
      fc.boolean(),
      (original, mineEdits, latestEdits, choices, chooseAll, json) => {
        const apply = (made: Version): Version =>
          Object.fromEntries(fields.map(({ key }) => [key, (original[key] + made[key]) % 3]));
        const mine = apply(mineEdits);
        const latest = apply(latestEdits);
        const expected: Version = {};
        let unresolved = false;
        for (const [label, group] of Object.entries(groups)) {
          const mineChanged = group.some(({ key }) => mine[key] !== original[key]);
          const latestChanged = group.some(({ key }) => latest[key] !== original[key]);
          const conflict =
            mineChanged && latestChanged && group.some(({ key }) => mine[key] !== latest[key]);
          if (conflict && chooseAll) choices[label] ??= "mine";
          if (conflict && !choices[label]) unresolved = true;
          const takesMine = conflict ? choices[label] === "mine" : mineChanged;
          for (const { key } of group) expected[key] = (takesMine ? mine : latest)[key];
        }

        const { source, pipelineName } = definition(mine);
        const theirs = definition(latest);
        const plan = planDraftReview(
          definition(original),
          json
            ? { kind: "json", text: JSON.stringify(source) }
            : { kind: "structured", value: source },
          theirs,
          pipelineName,
        );
        if (!plan.ok) throw new Error(plan.message);
        const merged = resolveDraftReview(theirs, plan, choices);
        expect(merged).toEqual(unresolved ? null : definition(expected));
      },
    ),
    { numRuns: 300 },
  );
});
