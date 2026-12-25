// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadStylesheet } from "@/app/stylesheet.fixtures";

import type { ConnectorInstallation, ConnectorProvider } from "./resources";
import { ConnectorSetup } from "./setup";

const id = (slot: number) => `64500000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const statuses = ["connected", "disconnected", "credential_unavailable"] as const;
const providers = ["github", "linear", "slack"] as const;
const names = { github: "GitHub", linear: "Linear", slack: "Slack" };
const screenSize = { width: 1280 };

type State = {
  provider: ConnectorProvider;
  installations: ConnectorInstallation[];
  /** The installation of the mapped resource, when there is one. */
  selected: number;
};
const state = fc
  .record({
    provider: fc.constantFrom(...providers),
    statuses: fc.array(fc.constantFrom(...statuses), { maxLength: 3 }),
  })
  .chain(({ provider, statuses }) =>
    fc.record<State>({
      provider: fc.constant(provider),
      installations: fc.constant(
        statuses.map((status, index) => ({
          id: id(index + 1),
          provider,
          generation: 2,
          status,
          externalTenantId: `tenant-${index}`,
          externalInstallationId: `installation-${index}`,
        })),
      ),
      selected: fc.integer({ min: -1, max: statuses.length - 1 }),
    }),
  );
const connected = ({ installations }: State) =>
  installations.some(({ status }) => status === "connected");

function show({ provider, installations, selected }: State) {
  return render(
    <ConnectorSetup
      disabled={false}
      endpoint="/connectors"
      installation={installations[selected]}
      installations={installations}
      onChanged={() => undefined}
      provider={provider}
      resources={[]}
      workspaceSlug="acme"
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ConnectorSetup", () => {
  // Fix: 1da08d00 (#1196)
  it("offers to check GitHub or Linear access exactly while no installation is connected, and to find resources otherwise", () => {
    fc.assert(
      fc.property(
        state.filter(({ provider }) => provider !== "slack"),
        (shown) => {
          show(shown);
          try {
            const label = screen.getByRole("button", { name: /^(Check|Find) / }).textContent;
            if (connected(shown)) expect(label).toMatch(/^Find (repositories|teams)$/);
            else expect(label).toBe(`Check ${names[shown.provider]} access`);
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: 4fc30fdf (#1226)
  it.each(providers)(
    "links %s setup only to that provider's Workspace integrations section or to a section on this page",
    (provider) => {
      fc.assert(
        fc.property(
          state.map((value) => ({
            ...value,
            installations: value.installations.map((item) => ({ ...item, provider })),
            provider,
          })),
          (shown) => {
            const { container } = show(shown);
            try {
              const links = [...container.querySelectorAll("a")];
              if (provider === "github") expect(links).toHaveLength(connected(shown) ? 0 : 1);
              const dead = links
                .map((link) => link.getAttribute("href") ?? "")
                .filter((href) =>
                  href.startsWith("#")
                    ? !document.getElementById(href.slice(1))
                    : href !== `/w/acme/workspace/integrations#${provider}`,
                );
              expect(dead).toEqual([]);
            } finally {
              cleanup();
            }
          },
        ),
        { numRuns: 25 },
      );
    },
  );

  // Fix: 1da08d00 (#1196)
  it("keeps the confirmed access label on its own line, apart from the button that follows it", async () => {
    const cases = fc.record({
      shown: state.filter((value) => value.provider !== "slack" && !connected(value)),
      tenant: fc.nat(3),
    });
    const { value } = await loadStylesheet([
      "block",
      "contents",
      "flex",
      "grid",
      "inline",
      "inline-flex",
      "ui-button",
    ]);
    const inline = (element: Element) =>
      (
        value(element, "display", screenSize) ??
        (/^(a|button|span|strong)$/i.test(element.tagName) ? "inline" : "block")
      ).startsWith("inline");
    await fc.assert(
      fc.asyncProperty(cases, async ({ shown, tenant }) => {
        const kind = shown.provider === "github" ? "repository" : "team";
        vi.stubGlobal("fetch", async () =>
          Response.json({
            provider: shown.provider,
            kind,
            tenant: { id: `tenant-${tenant}`, label: "Demo organization" },
            nextCursor: null,
            resources: [],
          }),
        );
        show(shown);
        try {
          await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: /^Check / }));
          });
          const label = await screen.findByRole("img", { name: /^Access confirmed/ });
          const action = screen.getByRole("button", { name: /^(Connect|Reconnect) / });
          let panel = label.parentElement!;
          while (!panel.contains(action)) panel = panel.parentElement!;
          const [first, next] = [label, action].map(
            (element) => [...panel.children].find((child) => child.contains(element))!,
          );
          expect(inline(first) && inline(next)).toBe(false);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 15 },
    );
  });
});
