// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";

import { ServiceCredentialsPanel } from "./service-credentials-panel";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const reply = (status: number, body: unknown) => ({
  ok: status < 300,
  status,
  json: async () => body,
});

const rejected = [400, 401, 403, 404, 409, 413, 415, 422];
/** Every way a write can end without an accepted receipt. */
const outcome = fc.oneof(
  { arbitrary: fc.constant({ kind: "lost" as const, status: 0, envelope: false }), weight: 2 },
  {
    arbitrary: fc.record({
      kind: fc.constant("status" as const),
      status: fc.constantFrom(408, 429, 500, 502, 503, 504, ...rejected),
      envelope: fc.boolean(),
    }),
    weight: 4,
  },
  { arbitrary: fc.constant({ kind: "garbled" as const, status: 200, envelope: false }), weight: 1 },
);
type Outcome = { kind: "lost" | "status" | "garbled"; status: number; envelope: boolean };
/** A 409 says the binding changed, so it needs a read too. Other explicit rejections changed nothing. */
const needsRead = ({ kind, status, envelope }: Outcome) =>
  kind !== "status" || !envelope || !rejected.includes(status) || status === 409;

const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });

async function press(label: string) {
  const target = [...document.querySelectorAll<HTMLElement>("button, [role=option]")].find(
    // An action button also holds its pending label.
    ({ textContent }) => textContent?.trim().endsWith(label),
  );
  if (!target || target.matches(":disabled")) return;
  fireEvent.click(target);
  await settle();
}

const writes = {
  attach: async () => {
    const secrets = document.querySelector<HTMLElement>("[role=combobox]");
    if (secrets?.textContent?.includes("Choose a saved secret")) {
      fireEvent.click(secrets);
      await press("DEPLOY_KEY");
    }
    await press("Attach saved secret");
  },
  revoke: async () => {
    await press("Revoke binding");
    // The confirmation repeats the label inside the dialog.
    const confirm = document.querySelector<HTMLButtonElement>(
      "[role=alertdialog] .ui-button-danger",
    );
    if (confirm && !confirm.disabled) fireEvent.click(confirm);
    await settle();
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Fix: 8d9f7b58 (#932)
it.each(["attach", "revoke"] as const)(
  "sends no further write after an unconfirmed or conflicting %s until the bindings were read again",
  async (action) => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ outcome, failedReads: fc.integer({ min: 0, max: 2 }) }), {
          maxLength: 2,
        }),
        async (more) => {
          // A failed run leaves its page behind, which would mislead shrinking.
          cleanup();
          const attempts = [
            // One of each kind that needs a read, then anything.
            { outcome: { kind: "lost" as const, status: 0, envelope: false }, failedReads: 1 },
            { outcome: { kind: "status" as const, status: 409, envelope: true }, failedReads: 0 },
            ...more,
          ];
          let readable = true;
          let next: Outcome = attempts[0].outcome;
          let posts = 0;
          vi.stubGlobal("fetch", async (_url: string, options?: RequestInit) => {
            if (options?.method === "POST") {
              posts += 1;
              if (next.kind === "lost") throw new TypeError("Failed to fetch");
              return reply(next.status, next.envelope ? { error: "Refused." } : {});
            }
            if (!readable) return reply(503, { error: "Unavailable." });
            return reply(200, {
              binding:
                action === "revoke"
                  ? {
                      id: id(4),
                      version: 1,
                      status: "ready",
                      materialRevision: 1,
                      rotatedAt: null,
                      secretKey: "DEPLOY_KEY",
                    }
                  : null,
              availableBinding: null,
              grantMatches: true,
              eligibleSecrets: [{ id: id(5), key: "DEPLOY_KEY" }],
            });
          });
          const view = render(
            <ServiceCredentialsPanel
              canUseBinding
              endpoint="/secret-bindings"
              onUseBinding={() => undefined}
              scope={{
                provider: "codex",
                grantId: id(1),
                grantVersion: 1,
                agentId: id(2),
                ...(action === "revoke" ? { bindingId: id(4) } : {}),
              }}
              workspaceSlug="acme"
            />,
            { wrapper: PortalRootProvider },
          );
          await settle();
          let sent = 0;
          for (const { outcome, failedReads } of attempts) {
            next = outcome;
            await writes[action]();
            expect(posts, "a write is offered once the bindings are known").toBe((sent += 1));
            if (!needsRead(outcome)) continue;
            await writes[action]();
            expect(posts, `replayed after ${JSON.stringify(outcome)}`).toBe(sent);
            readable = false;
            for (let read = 0; read < failedReads; read += 1) {
              await press("Refresh status");
              await writes[action]();
              expect(posts, "replayed after a failed read").toBe(sent);
            }
            readable = true;
            await press("Refresh status");
          }
          view.unmount();
        },
      ),
      { numRuns: 10 },
    );
  },
);
