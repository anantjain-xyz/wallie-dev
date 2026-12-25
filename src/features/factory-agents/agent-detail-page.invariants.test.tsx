// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import AgentPage from "@/app/w/[workspaceSlug]/(app)/agents/[agentId]/page";

const loaders = vi.hoisted(() => ({ loadAgentPageScope: vi.fn(), loadAgentDetail: vi.fn() }));
vi.mock("./agent-pages-data", () => loaders);
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("Not found");
  },
  useParams: () => ({ workspaceSlug: "release" }),
  usePathname: () => "/w/release/agents",
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
// An async server component, which reads the workspace scope from the database.
vi.mock("@/components/app-shell/workspace-factory-page.server", () => ({
  WorkspaceResourceScope: () => null,
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ pushToast: vi.fn() }) }));

const id = (n: number) => `55200000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const agent = { id: id(900), name: "Release agent", slug: "release-agent", is_default: false };
const factory = { id: id(901), name: "Release", status: "active", isDefault: true };

afterEach(cleanup);

async function page(revisionNumber: number, prompt: string) {
  const latest = {
    id: id(revisionNumber),
    agent_id: agent.id,
    revision_number: revisionNumber,
    prompt_md: prompt,
    created_at: "2026-11-15T00:00:00Z",
  };
  loaders.loadAgentPageScope.mockResolvedValue({
    factories: [factory],
    scope: { factory, workspaceId: id(902), canEditPrompt: true, canEditDefinition: false },
  });
  loaders.loadAgentDetail.mockResolvedValue({
    agent,
    bindings: null,
    hasPublishedDefinition: false,
    releaseNumber: null,
    usesFactoryDefault: false,
    publishedPrompt: null,
    latest,
    selected: latest,
    revisions: [latest],
    nextBeforeRevisionNumber: null,
  });
  return AgentPage({
    params: Promise.resolve({ workspaceSlug: "release", agentId: agent.id }),
    searchParams: Promise.resolve({ factory: factory.id }),
  });
}

// Fix: b314dfbd (#820)
it("keeps an unsaved prompt draft whenever the agent page refreshes with newer revisions", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.string({ minLength: 1, maxLength: 40 }).filter((text) => !/[\r\0]/.test(text)),
      fc.array(fc.tuple(fc.integer({ min: 1, max: 5 }), fc.string({ maxLength: 20 })), {
        minLength: 1,
        maxLength: 3,
      }),
      async (words, refreshes) => {
        cleanup();
        const draft = `Draft: ${words}`;
        let revision = 1;
        const view = render(await page(revision, "Starting prompt"));
        const field = () =>
          screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Implementation prompt" });
        fireEvent.change(field(), { target: { value: draft } });
        for (const [newer, theirs] of refreshes) {
          revision += newer;
          view.rerender(await page(revision, theirs));
          expect(field().value).toBe(draft);
        }
        view.unmount();
      },
    ),
    { numRuns: 12 },
  );
});
