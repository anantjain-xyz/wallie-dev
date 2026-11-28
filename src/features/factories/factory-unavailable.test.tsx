import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { activeFactories } = vi.hoisted(() => ({ activeFactories: vi.fn() }));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: activeFactories,
}));

import { FactoryUnavailable } from "./factory-unavailable";

describe("FactoryUnavailable", () => {
  beforeEach(() => {
    activeFactories.mockReset().mockResolvedValue([{ id: "fictional-active", status: "active" }]);
  });

  it("links to the workspace-scoped aggregate sessions view without a detail id", async () => {
    const html = renderToStaticMarkup(
      await FactoryUnavailable({ title: "Agents", workspaceSlug: "acme" }),
    );

    expect(html).toContain("Factory unavailable");
    expect(html).toContain("View all sessions");
    expect(html).toContain('href="/w/acme/sessions?factory=all"');
    expect(html).not.toContain("agentId=");
    expect(html).not.toContain("scorerId=");
    expect(html).not.toContain("sessionId=");
  });

  it("renders optional recovery actions in the page header", async () => {
    const html = renderToStaticMarkup(
      await FactoryUnavailable({
        actions: <button type="button">Switch factory</button>,
        title: "Agents",
        workspaceSlug: "acme",
      }),
    );

    expect(html).toContain("Switch factory");
  });

  it("asks for access instead of linking to another blocked page when there are no active factories", async () => {
    activeFactories.mockResolvedValue([{ id: "fictional-history", status: "archived" }]);
    const html = renderToStaticMarkup(
      await FactoryUnavailable({ title: "Runs", workspaceSlug: "acme" }),
    );
    expect(html).toContain("No factory access");
    expect(html).toContain("Ask a workspace admin for access to a factory.");
    expect(html).not.toContain("View all sessions");
    expect(html).not.toContain("Manage factories");
  });

  it("keeps a supplied management recovery with no active factories, without showing names", async () => {
    activeFactories.mockResolvedValue([]);
    const html = renderToStaticMarkup(
      await FactoryUnavailable({
        title: "Runs",
        workspaceSlug: "acme",
        manageFactoriesHref: "/w/acme/settings?category=workspace#factories",
      }),
    );
    expect(html).toContain("Factory unavailable");
    expect(html).toContain("Manage factories");
    expect(html).not.toContain("View all sessions");
    expect(html).not.toContain("Ask a workspace admin");
  });
});
