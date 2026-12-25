// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { onboardingData, workspaceSecret } from "@/features/onboarding/fixtures";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import LinearStep from "@/features/onboarding/steps/linear-step";

const savedKey = workspaceSecret("LINEAR_API_KEY");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The workspace as the server keeps it, and the footer state the step last reported. */
function visitSetup(keySaved: boolean) {
  const server = { answers: { save: true, test: true }, keySaved };
  const footer: { state: OnboardingStepActionState | null } = { state: null };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    if (String(input) === "/api/secrets") {
      if (!server.answers.save) return Response.json({ error: "No." }, { status: 500 });
      server.keySaved = true;
      return Response.json({ secret: savedKey });
    }
    return server.answers.test
      ? Response.json({ ok: true })
      : Response.json({ error: "Provider detail." }, { status: 400 });
  });
  const load = () => onboardingData({ linearSecret: server.keySaved ? savedKey : null });
  function Visit() {
    const [data, setData] = useState(load);
    return (
      <LinearStep
        data={data}
        isSaving={false}
        onCompleteStep={async () => true}
        onDataChange={() => {}}
        onRefresh={async () => {
          setData(load());
          return true;
        }}
        onRepositoryOnboardingChange={() => {}}
        onRepositorySetupMessage={() => {}}
        onSelectGithubRepository={async () => true}
        onSelectStep={() => {}}
        onStepActionStateChange={(state) => (footer.state = state)}
      />
    );
  }
  return {
    canContinue: () => footer.state?.continueBlockedReason === null,
    open: () => {
      cleanup();
      render(<Visit />);
    },
    server,
  };
}

const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

describe("linear step across visits", () => {
  // Fix: 4b180b85 (#1262)
  it("lets Continue through on a fresh visit exactly when the server holds a key, so a reload never blocks a Continue that was allowed", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(
          fc.record({
            kind: fc.constantFrom("save", "save", "test", "reload"),
            save: fc.constantFrom(true, true, false),
            test: fc.boolean(),
          }),
          { maxLength: 5 },
        ),
        async (keySaved, steps) => {
          const setup = visitSetup(keySaved);
          setup.open();
          // End every run with a key that was saved and accepted, then a reload.
          const accepted = { kind: "save", save: true, test: true } as const;
          for (const { kind, save, test } of [...steps, accepted]) {
            setup.server.answers = { save, test };
            if (kind === "save") {
              const replace = screen.queryByRole("button", { name: "Replace key" });
              if (replace) await press("Replace key");
              fireEvent.change(screen.getByLabelText(/^(New )?Linear API key$/u), {
                target: { value: "lin_api_fixture" },
              });
              await press("Save and test key");
            } else if (kind === "test" && setup.server.keySaved) {
              await press("Test key");
            }
            const allowed = setup.canContinue();
            if (kind !== "reload" && kind !== "test" && !(save && test)) continue;
            setup.open();
            expect(setup.canContinue()).toBe(setup.server.keySaved);
            if (allowed) expect(setup.canContinue()).toBe(true);
          }
          expect(setup.canContinue()).toBe(true);
        },
      ),
      { numRuns: 12 },
    );
  });
});
