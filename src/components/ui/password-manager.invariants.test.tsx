// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceOnboardingForm } from "@/components/onboarding/workspace-onboarding-form";
import { onboardingData } from "@/features/onboarding/fixtures";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import { AGENT_PROVIDER_DISPLAY_ORDER } from "@/lib/agent-config/contracts";

import { renderInPage, setUpOverlayDom } from "./overlay-dom.fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, replace() {} }) }));

setUpOverlayDom();

/** The attribute each password manager documents for skipping a field. */
const OPT_OUTS = {
  autocomplete: "off",
  "data-1p-ignore": "",
  "data-bwignore": "",
  "data-form-type": "other",
  "data-lpignore": "true",
};

const text = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 .-]{0,20}$/);
const page = { after: 0, before: 0, depth: 0 };

/** Name, address, model and limit fields; credentials (password) and search boxes are not among them. */
function identifierFields() {
  return [...document.querySelectorAll<HTMLInputElement>("input")].filter((input) =>
    ["number", "text"].includes(input.type),
  );
}

function expectOptedOut(fields: HTMLInputElement[]) {
  for (const field of fields) {
    const found = Object.fromEntries(
      Object.keys(OPT_OUTS).map((name) => [name, field.getAttribute(name)]),
    );
    expect({ field: field.name || field.id, ...found }).toMatchObject(OPT_OUTS);
  }
}

describe("password manager invariants", () => {
  // Fix: fc095b40 (#1240)
  it("keeps autofill off every identifier field of workspace creation and agent setup, in every state", () => {
    const creation = fc.record({
      address: fc.option(text),
      name: text,
      surface: fc.constant("create workspace" as const),
    });
    const agentSetup = fc.record({
      model: fc.oneof(text, fc.constant(null)),
      provider: fc.constantFrom(...AGENT_PROVIDER_DISPLAY_ORDER),
      surface: fc.constant("agent setup" as const),
    });

    fc.assert(
      fc.property(fc.oneof(creation, agentSetup), (state) => {
        vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
        if (state.surface === "create workspace") {
          const view = renderInPage(<WorkspaceOnboardingForm appHost="wallie.dev" />, page);
          fireEvent.change(screen.getByLabelText("Workspace name"), {
            target: { value: state.name },
          });
          fireEvent.click(screen.getByRole("button", { name: "Change address" }));
          if (state.address !== null)
            fireEvent.change(screen.getByLabelText("Address"), {
              target: { value: state.address },
            });
          expect(identifierFields()).toHaveLength(2);
          expectOptedOut(identifierFields());
          view.unmount();
          return;
        }

        const view = renderInPage(
          <RuntimeStep
            data={onboardingData({
              agentConfig: { agent_model: state.model, agent_provider: state.provider },
            })}
            isSaving={false}
            onCompleteStep={async () => true}
            onDataChange={() => {}}
            onRefresh={async () => true}
            onRepositoryOnboardingChange={() => {}}
            onRepositorySetupMessage={() => {}}
            onSelectGithubRepository={async () => true}
            onSelectStep={() => {}}
          />,
          page,
        );
        fireEvent.click(screen.getByText("Concurrency, stall timeout and retries"));
        fireEvent.click(screen.getByRole("combobox", { name: "Model" }));
        fireEvent.click(screen.getByRole("option", { name: "Custom model" }));
        expect(identifierFields().length).toBeGreaterThanOrEqual(4);
        expectOptedOut(identifierFields());
        view.unmount();
      }),
      { numRuns: 16 },
    );
  });
});
