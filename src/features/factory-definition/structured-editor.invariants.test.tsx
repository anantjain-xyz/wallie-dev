// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

import { AGENT_PROVIDERS } from "@/lib/agent-config/contracts";
import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import type { FactoryEditorSnapshot } from "@/lib/factory-definitions/editor-contracts";
import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";

import { StructuredFactoryDefinitionEditor } from "./structured-editor";

type ArchivedStage = NonNullable<FactoryEditorSnapshot["pipeline"]>["archivedStages"][number];

const id = (group: number, index = 0) =>
  `00000000-0000-4000-8000-${String(group * 1000 + index).padStart(12, "0")}`;
const stageFields = {
  description: "",
  promptTemplateMd: "Do the work.",
  anyoneCanApprove: true,
  approverMemberIds: [],
};
const definition: SerialFactoryDefinition = {
  schemaVersion: 1,
  kind: "serial",
  pipeline: id(1),
  repository: id(2),
  sandboxProvider: "vercel",
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: "high",
    stallTimeoutMs: 900_000,
    maxRetries: 3,
  },
  executionPolicy: null,
  deliveryPolicy: null,
  skills: [],
  tools: [],
  operatingRulesMd: "",
  stages: [{ id: id(3), slug: "plan", name: "Plan", ...stageFields }],
};
/** Prompt revisions of three agents: revision r belongs to agent r % 3. */
const promptRevisions = [0, 1, 2, 3, 4, 5].map((revision) => ({
  id: id(4, revision),
  agentId: id(5, revision % 3),
  label: `Prompt ${revision}`,
}));
const agentOf = (revision: number | null) => (revision === null ? null : revision % 3);

function renderEditor(initial: SerialFactoryDefinition, archivedStages: ArchivedStage[] = []) {
  // A failed run leaves its page behind, which would mislead shrinking.
  cleanup();
  let latest = initial;
  function Editor() {
    const [value, setValue] = useState(initial);
    latest = value;
    return (
      <StructuredFactoryDefinitionEditor
        enabledSandboxProviders={["vercel"]}
        namedReferences={{
          options: { implementationAgent: promptRevisions },
          hasMore: () => false,
          loadMore: () => undefined,
          pending: null,
        }}
        onChange={setValue}
        pipeline={{ id: id(1), name: "Delivery", liveName: "Delivery", archivedStages }}
        readySandboxProviders={["vercel"]}
        repositories={[{ id: id(2), fullName: "acme/app", isArchived: false }]}
        value={value}
      />
    );
  }
  const { unmount } = render(<Editor />);
  return { current: () => latest, unmount };
}

const agentField = "Implementation agent prompt revision";
function chooseAgent(revision: number | null) {
  fireEvent.click(screen.getByRole("combobox", { name: agentField }));
  fireEvent.click(
    within(screen.getByRole("listbox", { name: agentField })).getByRole("option", {
      name: revision === null ? "Use factory default" : promptRevisions[revision].label,
    }),
  );
}

afterEach(cleanup);

// Fix: e58e3555 (#823)
it("clears every secret binding when another implementation agent is picked, and keeps them for another prompt of the same agent", () => {
  const revision = fc.option(fc.integer({ min: 0, max: 5 }), { freq: 6 });
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 5 }),
      fc.array(revision, { maxLength: 2 }),
      fc.array(fc.boolean(), { minLength: 1, maxLength: 3 }),
      fc.boolean(),
      (first, rest, secrets, service) => {
        // Always one pick of each kind: the same agent's other prompt, then another agent.
        const picks = [(first + 3) % 6, (first + 1) % 6, ...rest];
        const bindings = secrets.map((secret, index) => ({
          toolRevisionId: id(6, index),
          operations: ["read_item"],
          // At least one binding holds a secret.
          ...(secret || index === 0 ? { secretBindingId: id(7, index) } : {}),
        }));
        const view = renderEditor({
          ...definition,
          implementationAgent: id(4, first),
          ...(service ? { credentialBindingId: id(8) } : {}),
          mcpBindings: bindings,
        });
        let agent = agentOf(first);
        let kept = true;
        for (const pick of picks) {
          chooseAgent(pick);
          kept &&= pick !== null && agentOf(pick) === agent;
          agent = agentOf(pick);
          const { credentialBindingId, implementationAgent, mcpBindings } = view.current();
          expect(implementationAgent).toBe(pick === null ? undefined : id(4, pick));
          expect(credentialBindingId).toBe(kept && service ? id(8) : undefined);
          expect(mcpBindings).toEqual(
            bindings.map((binding) =>
              kept ? binding : { ...binding, secretBindingId: undefined },
            ),
          );
        }
        view.unmount();
      },
    ),
    { numRuns: 6 },
  );
});

it("keeps the service credential binding only while the agent provider stays the same", () => {
  const providerField = "Agent provider";
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom(...AGENT_PROVIDERS), { minLength: 1, maxLength: 3 }),
      fc.boolean(),
      (providers, editOther) => {
        const view = renderEditor({ ...definition, credentialBindingId: id(8) });
        if (editOther) {
          fireEvent.change(document.getElementById("definition-field-agent-maxRetries")!, {
            target: { value: "2" },
          });
          expect(view.current().credentialBindingId).toBe(id(8));
        }
        let kept = true;
        for (const provider of [definition.agent.provider, ...providers]) {
          kept &&= provider === definition.agent.provider;
          fireEvent.click(screen.getByRole("combobox", { name: providerField }));
          fireEvent.click(
            within(screen.getByRole("listbox", { name: providerField })).getByRole("option", {
              name: AGENT_PROVIDER_LABELS[provider],
            }),
          );
          expect(view.current().agent.provider).toBe(provider);
          expect(view.current().credentialBindingId).toBe(kept ? id(8) : undefined);
        }
        view.unmount();
      },
    ),
    { examples: [[["claude-code"], false]], numRuns: 8 },
  );
});

// Fix: 49f27336 (#1003)
it("restores every archived stage with the runtime it was archived with, or without one", () => {
  const runtime = fc.record({
    provider: fc.constantFrom(...AGENT_PROVIDERS),
    model: fc.constantFrom("gpt-5.5", "claude-sonnet-4-6", "openai/gpt-5.5"),
    effort: fc.constantFrom(null, "low" as const, "high" as const),
  });
  fc.assert(
    fc.property(
      runtime,
      fc.array(fc.option(runtime, { nil: undefined }), { maxLength: 3 }),
      (own, others) => {
        const stages = [undefined, own, ...others].map((agent, index) => ({
          id: id(9, index),
          slug: `archived-${index}`,
          name: `Archived ${index}`,
          ...stageFields,
          ...(agent ? { agent } : {}),
        }));
        const view = renderEditor(
          definition,
          stages.map((stage, position) => ({
            ...stage,
            position,
            pipelineId: definition.pipeline,
            archivedAt: "2026-12-01T00:00:00Z",
          })),
        );
        for (const { name } of stages) {
          fireEvent.click(
            screen.getByRole("button", { name: `Restore ${name} to draft`, hidden: true }),
          );
        }
        expect(view.current().stages).toStrictEqual([...definition.stages, ...stages]);
        view.unmount();
      },
    ),
    { numRuns: 6 },
  );
});
