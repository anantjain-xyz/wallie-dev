// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import type { AutomationSetupOptions } from "@/lib/factory-automations/operator-contracts";

import { AutomationEditorFields } from "./automation-editor-fields";

afterEach(cleanup);

const id = (n: number) => `66410000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const label = fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,18}[a-z]$/);
const setups = fc.record({
  agentName: fc.option(label, { nil: null }),
  workflows: fc.array(label, { maxLength: 3 }),
});

// Fix: 42b07149 (#945)
it("asks a new automation for an agent or workflow whenever one can be chosen, and calls none available only when there is none", () => {
  fc.assert(
    fc.property(setups, ({ agentName, workflows }) => {
      cleanup();
      const setup: AutomationSetupOptions = {
        assignment:
          agentName === null
            ? null
            : {
                agentName,
                definitionDigest: "a".repeat(64),
                definitionRevisionId: id(1),
                agentId: id(2),
                executionGrant: { id: id(3), version: 1 },
                servicePrincipalId: id(4),
                budgetPayerMemberId: id(5),
                credentialBindingId: id(6),
              },
        repositories: [],
        workflows: workflows.map((name, index) => ({
          id: id(10 + index),
          activationId: id(20 + index),
          name,
        })),
      };
      const view = render(
        <AutomationEditorFields changed={vi.fn()} disabled={false} setup={setup} />,
      );
      const choices = workflows.length + (agentName === null ? 0 : 1);
      const shown = screen.getByRole("combobox", { name: "Agent or workflow" }).textContent;
      if (choices) expect(shown).toMatch(/^Choose/);
      else expect(shown).toMatch(/^No .* available$/);
      view.unmount();
    }),
    { numRuns: 25 },
  );
});
