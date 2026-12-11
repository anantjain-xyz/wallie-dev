import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";

import { WorkspaceFactoriesSection } from "./workspace-factories-section";

const mocks = vi.hoisted(() => ({
  management: vi.fn(({ factoryId }: { factoryId: string }) => (
    <p>Archived panel for {factoryId}</p>
  )),
}));

vi.mock("@/features/settings/create-factory-dialog", () => ({
  CreateFactoryDialog: () => <button type="button">New factory</button>,
}));
vi.mock("@/features/settings/workspace-factory-management", () => ({
  WorkspaceFactoryManagement: mocks.management,
}));

const id = (index: number) => `00000000-0000-4000-8000-00000000000${index}`;
const studio: FactorySelectionOption = {
  canManage: true,
  id: id(1),
  isDefault: true,
  name: "Studio",
  slug: "default",
  status: "active",
};
const payments: FactorySelectionOption = {
  canManage: true,
  id: id(2),
  isDefault: false,
  name: "Payments",
  slug: "payments",
  status: "active",
};
const legacy: FactorySelectionOption = {
  canManage: true,
  id: id(3),
  isDefault: false,
  name: "Legacy",
  slug: "legacy",
  status: "archived",
};
const support: FactorySelectionOption = {
  canManage: false,
  id: id(4),
  isDefault: false,
  name: "Support",
  slug: "support",
  status: "active",
};

async function renderList(requestedManagement?: string) {
  const stream = await renderToReadableStream(
    <WorkspaceFactoriesSection
      canManage
      factories={Promise.resolve([studio, payments, legacy, support])}
      requestedManagement={requestedManagement}
      workspace={{ id: "workspace-1", name: "Northwind", slug: "northwind" }}
    />,
  );
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "");
}

function rowFor(html: string, factory: FactorySelectionOption) {
  const start = html.indexOf(`>${factory.name}</p>`);
  const end = html.indexOf("</li>", start);
  return html.slice(start, end);
}

beforeEach(() => vi.clearAllMocks());

describe("Settings → Workspace → Factories", () => {
  it("lists every factory and sends each active one's Manage action to its Access page", async () => {
    const html = await renderList();

    for (const factory of [studio, payments]) {
      const row = rowFor(html, factory);
      expect(row).toContain(`href="/w/northwind/governance?factory=${factory.id}#factory-members"`);
      expect(row).toContain(`aria-label="Manage ${factory.name}"`);
      expect(row).not.toContain('role="region"');
    }
    expect(rowFor(html, support)).not.toContain("Manage");
    expect(html).toContain("New factory");
  });

  it("keeps the archived factory's restore panel inline and its row anchor", async () => {
    const closed = await renderList();
    expect(rowFor(closed, legacy)).toContain('aria-expanded="false"');
    expect(closed).toContain(`id="factory-row-${legacy.id}"`);
    expect(closed).toContain('aria-label="Manage Legacy"');

    const open = await renderList(legacy.id);
    expect(open).toContain(`Archived panel for ${legacy.id}`);
    expect(open).toContain('id="factory-management"');
    expect(open).not.toContain("Factory management unavailable");
  });

  it("does not open a second editor when asked to manage an active factory", async () => {
    const html = await renderList(payments.id);

    expect(mocks.management).not.toHaveBeenCalled();
    expect(html).not.toContain("Factory management unavailable");
  });

  it("explains a factory the viewer cannot manage", async () => {
    const html = await renderList(support.id);

    expect(html).toContain("Factory management unavailable");
    expect(mocks.management).not.toHaveBeenCalled();
  });
});
