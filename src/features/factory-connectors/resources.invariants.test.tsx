// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadStylesheet } from "@/app/stylesheet.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { ConnectorInventory } from "@/lib/connectors/diagnostics-contracts";

import { ConnectorResources, type ConnectorProvider, type ConnectorResource } from "./resources";

const route = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  useSearchParams: () => new URLSearchParams(route.query),
}));

const id = (slot: number) => `64600000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const statuses = ["connected", "disconnected", "credential_unavailable"] as const;
const kinds = { github: "repository", linear: "team", slack: "channel" } as const;

/** Every connection status, with no mapping, an active one and a disabled one. */
function inventories(provider: ConnectorProvider): ConnectorInventory[] {
  const installed = statuses.flatMap((status) =>
    [null, true, false].map((enabled) => {
      const resource: ConnectorResource | null =
        enabled === null
          ? null
          : {
              id: id(2),
              installationId: id(1),
              provider,
              kind: kinds[provider],
              externalId: "external",
              label: "Mapped",
              mappingRevision: 1,
              enabled,
              connectionStatus: status,
              githubRequests:
                provider === "github"
                  ? [{ sourceKind: "issue", revision: 1, enabled, labelId: 7 }]
                  : [],
            };
      return {
        canConfigure: true,
        installations: [
          {
            id: id(1),
            provider,
            generation: 1,
            status,
            externalTenantId: "tenant",
            externalInstallationId: "installation",
          },
        ],
        resources: resource ? [resource] : [],
      };
    }),
  );
  return [{ canConfigure: true, installations: [], resources: [] }, ...installed];
}

/** Renders the settings and returns the box that holds the connector sections. */
async function showSections(provider: ConnectorProvider, inventory: ConnectorInventory) {
  route.query = provider === "slack" ? "connector=slack" : "";
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/connectors")) return Response.json(inventory);
    if (url.includes("/deliveries"))
      return Response.json({ deliveries: [], linearDiscovery: null, nextCursor: null });
    return Response.json({ error: "Not part of this test." }, { status: 503 });
  });
  await act(async () => {
    render(
      <OverlayProvider>
        <ConnectorResources factoryId="f" workspaceId="w" workspaceSlug="acme" />
      </OverlayProvider>,
    );
  });
  if (provider === "linear") {
    await act(async () => {
      fireEvent.click(screen.getByRole("combobox", { name: "Provider" }));
    });
    await act(async () => {
      const list = within(screen.getByRole("listbox"));
      fireEvent.click(list.getByRole("option", { name: "Linear" }));
    });
  }
  await waitFor(() => expect(screen.queryByText("Loading connector settings…")).toBeNull());
  const setup = await screen.findByRole("heading", { name: "Connector setup" });
  return setup.parentElement!.parentElement!;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ConnectorResources", () => {
  // Fix: 1da08d00 (#1196)
  it.each(["github", "linear", "slack"] as const)(
    "draws exactly one line above each %s setup section, for every connection and mapping state",
    async (provider) => {
      const layouts: { boxes: Element; sections: number }[] = [];
      for (const inventory of inventories(provider)) {
        const box = await showSections(provider, inventory);
        layouts.push({ boxes: box.cloneNode(true) as Element, sections: box.children.length });
        cleanup();
      }
      expect(new Set(layouts.map(({ sections }) => sections)).size).toBeGreaterThan(1);

      const measured = layouts.flatMap(({ boxes }) => [boxes, ...boxes.children]);
      const { rules } = await loadStylesheet(
        new Set(measured.flatMap((element) => [...element.classList])),
      );
      // jsdom can't match a class name that contains `>`, so classes get plain names first.
      const plain = (name: string) =>
        `c${name.replace(/[^\w]/g, (char) => `_${char.charCodeAt(0)}`)}`;
      for (const element of measured)
        element.className = [...element.classList].map(plain).join(" ");
      const line = (element: Element, edge: "bottom" | "top") => {
        const widths = rules.flatMap(({ declarations, pseudo, selector }) => {
          const width = declarations.find(({ prop }) =>
            [`border-${edge}-width`, "border-width"].includes(prop),
          );
          if (!width || pseudo) return [];
          const matcher = selector.replace(
            /\.((?:\\.|[\w-])+)/g,
            (_match, name: string) => `.${plain(name.replace(/\\(.)/g, "$1"))}`,
          );
          return element.matches(matcher) ? [parseFloat(width.value)] : [];
        });
        return widths.at(-1) ?? 0;
      };
      for (const { boxes } of layouts) {
        const sections = [...boxes.children];
        const lines = sections.map(
          (section, index) =>
            line(section, "top") +
            (index ? line(sections[index - 1], "bottom") : line(boxes, "top")),
        );
        expect(lines).toEqual(sections.map(() => 1));
      }
    },
  );
});
