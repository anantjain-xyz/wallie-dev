// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";

import { ApproveGrant, CreateServicePrincipal, RevokeGrant } from "./governance-actions";

const mocks = vi.hoisted(() => ({ push: vi.fn(), pushToast: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks }));
vi.mock("@/components/ui/toast", async (original) => ({
  ...(await original<typeof import("@/components/ui/toast")>()),
  useToast: () => ({ pushToast: mocks.pushToast }),
}));

const id = (n: number) => `60900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { factoryId: id(1), workspaceId: id(2), workspaceSlug: "example" };
const [grantId, principalId] = [id(3), id(4)];
const revokedAt = "2026-11-26T00:00:00Z";

/** Answers that prove nothing about the change; `null` stands for a lost response. */
const page = fc.constantFrom("", "<h1>Bad gateway</h1>", "null", "[]", '"ok"', "0");
const noAnswer = (complete: unknown) =>
  fc.oneof(
    fc.constant(null),
    fc.record({
      body: fc.oneof(
        page,
        fc.constant(JSON.stringify(complete)),
        fc.string({ minLength: 1 }).map((error) => JSON.stringify({ error })),
      ),
      status: fc.integer({ max: 599, min: 500 }),
    }),
    fc.record({ body: page, status: fc.constantFrom(200, 400, 403, 409) }),
  );
const receipt = (value: fc.Arbitrary<unknown>) =>
  fc.record({ body: value.map((json) => JSON.stringify(json)), status: fc.constant(200) });

function answerWith(answer: { body: string; status: number } | null) {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", async () => {
    if (!answer) throw new TypeError("Failed to fetch");
    return new Response(answer.body, { status: answer.status });
  });
}

function claims() {
  const { push, pushToast, refresh } = mocks;
  return [push, pushToast, refresh].reduce((total, { mock }) => total + mock.calls.length, 0);
}

setUpOverlayDom();

describe("RevokeGrant", () => {
  const version = fc.integer({ max: 1_000, min: 1 });
  const revoke = async (answer: { body: string; status: number } | null, current: number) => {
    answerWith(answer);
    render(
      <OverlayProvider>
        <RevokeGrant
          dependencies={[]}
          dependencyLookup="checked"
          grantId={grantId}
          pinned={false}
          scope={scope}
          target="Release runner"
          version={current}
        />
      </OverlayProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Revoke grant/ }));
    await act(async () => {
      const dialog = within(screen.getByRole("alertdialog"));
      fireEvent.click(dialog.getByRole("button", { name: "Revoke grant" }));
    });
  };
  const expectClosed = (closed: boolean) => {
    expect(screen.queryAllByRole("alertdialog")).toHaveLength(closed ? 0 : 1);
    expect(screen.queryAllByText(/^Couldn’t confirm grant revocation\./)).toHaveLength(
      closed ? 0 : 1,
    );
    expect(claims()).toBe(closed ? 1 : 0);
  };

  // Fix: 1dc0e119 (#931)
  it("closes only for a receipt of the same grant at the next version with a revocation time", async () => {
    const changes = fc.record({
      id: fc.oneof(
        { arbitrary: fc.constant(grantId), weight: 4 },
        { arbitrary: fc.constantFrom(principalId, "", null), weight: 1 },
      ),
      revoked_at: fc.constantFrom(revokedAt, revokedAt, revokedAt, null, undefined),
      step: fc.constantFrom(1, 1, 1, 0, 2, -1),
    });
    await fc.assert(
      fc.asyncProperty(version, changes, async (current, { step, ...grant }) => {
        const body = JSON.stringify({ grant: { ...grant, version: current + step } });
        try {
          await revoke({ body, status: 200 }, current);
          expectClosed(grant.id === grantId && step === 1 && grant.revoked_at === revokedAt);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 60 },
    );
  }, 20_000);

  // Fix: 1dc0e119 (#931)
  it("reports the revocation as unconfirmed for every lost, failed or unreadable answer", async () => {
    await fc.assert(
      fc.asyncProperty(
        version.chain((current) =>
          fc.tuple(
            fc.constant(current),
            noAnswer({ grant: { id: grantId, revoked_at: revokedAt, version: current + 1 } }),
          ),
        ),
        async ([current, answer]) => {
          try {
            await revoke(answer, current);
            expectClosed(false);
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 60 },
    );
  }, 20_000);
});

describe("CreateServicePrincipal and ApproveGrant", () => {
  // Any id is news to these two: the command creates the record.
  const answers = (record: "grant" | "principal") => {
    const created = { [record]: { id: grantId } };
    return fc.oneof(
      { arbitrary: receipt(fc.constant(created)), weight: 1 },
      {
        arbitrary: fc.oneof(
          noAnswer(created),
          receipt(
            fc.oneof(
              fc.constantFrom({}, { [record]: null }, { [record]: {} }, { id: grantId }),
              fc.string().map((text) => ({ [record]: { id: `not an id ${text}` } })),
            ),
          ),
        ),
        weight: 6,
      },
    );
  };
  const proves = (record: string, answer: { body: string; status: number } | null) =>
    answer?.status === 200 && answer.body === JSON.stringify({ [record]: { id: grantId } });

  // Fix: 1dc0e119 (#931)
  it("opens the new service principal only when the answer names it, and says every lost, failed, unreadable or nameless answer could not be confirmed", async () => {
    await fc.assert(
      fc.asyncProperty(answers("principal"), async (answer) => {
        answerWith(answer);
        try {
          render(
            <OverlayProvider>
              <CreateServicePrincipal factoryName="Release factory" scope={scope} />
            </OverlayProvider>,
          );
          fireEvent.click(screen.getByRole("button", { name: "New service principal" }));
          fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
            target: { value: "Release runner" },
          });
          await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Create service principal" }));
          });
          const proven = proves("principal", answer);
          expect(claims()).toBe(proven ? 1 : 0);
          expect(screen.queryAllByRole("dialog")).toHaveLength(proven ? 0 : 1);
          expect(
            screen.queryAllByText(/^Couldn’t confirm the service principal was created\./),
          ).toHaveLength(proven ? 0 : 1);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 60 },
    );
  }, 20_000);

  // Fix: 1dc0e119 (#931)
  it("announces an approved grant only when the answer names it, and says every lost, failed, unreadable or nameless answer could not be confirmed", async () => {
    const choices = (n: number, label: string) => [{ id: id(n), label }];
    const requirements = {
      maxCostUsd: 0.05,
      maxExecutionMs: 90_000,
      maxRepairAttempts: 2,
      maxTotalTokens: 1_200,
      version: 1 as const,
    };
    await fc.assert(
      fc.asyncProperty(answers("grant"), async (answer) => {
        answerWith(answer);
        try {
          render(
            <OverlayProvider>
              <ApproveGrant
                isOperator
                members={choices(5, "Jamie Sample")}
                policies={[{ id: id(6), label: "Revision 3", requirements }]}
                principals={choices(4, "Runner")}
                repositories={choices(7, "example/releases")}
                scope={scope}
                selectedPrincipal={principalId}
                tools={[]}
              />
            </OverlayProvider>,
          );
          for (const [label, name] of [
            ["Writable repository", "example/releases"],
            ["Execution policy", /Revision 3/],
            ["Budget payer", "Jamie Sample"],
          ] as const) {
            fireEvent.click(screen.getByLabelText(label, { selector: "[role=combobox]" }));
            fireEvent.click(screen.getByText(name, { selector: "[role=option] *" }));
          }
          fireEvent.change(screen.getByLabelText("Expires at"), {
            target: { value: "2099-07-01T10:00" },
          });
          const submit = screen.getByRole("button", { name: "Approve grant" });
          await act(async () => {
            fireEvent.submit(submit.closest("form")!);
          });
          const proven = proves("grant", answer);
          // A toast and the grant's page.
          expect(claims()).toBe(proven ? 2 : 0);
          expect(screen.queryAllByText(/^Couldn’t confirm grant approval\./)).toHaveLength(
            proven ? 0 : 1,
          );
        } finally {
          cleanup();
        }
      }),
      { numRuns: 25 },
    );
  }, 20_000);
});
