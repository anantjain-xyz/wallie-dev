// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { ShellHeader } from "@/components/app-shell/shell-header";
import {
  workspaceScopeLocationKey,
  type WorkspaceScope,
} from "@/components/app-shell/workspace-location";
import { WorkspaceScopeHandoff } from "@/components/app-shell/workspace-scope-context";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { CreateSessionInput, SessionCreationFactory } from "@/features/sessions/client";
import { resetSessionRepositoryCacheForTests } from "@/features/sessions/session-repository-cache";

const page = vi.hoisted(() => ({ pathname: "", search: "" }));
const server = vi.hoisted(() => ({
  createSessionFromClient: vi.fn<(input: CreateSessionInput) => Promise<never>>(),
  loadSessionCreationFactoriesFromClient: vi.fn<() => Promise<SessionCreationFactory[]>>(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => page.pathname,
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(page.search),
}));
vi.mock("@/features/sessions/client", async (importActual) => ({
  ...(await importActual<typeof import("@/features/sessions/client")>()),
  ...server,
  loadSessionRepositoryOptionsFromClient: async ({ factoryId }: { factoryId: string }) => ({
    defaultGithubRepositoryId: "repo-1",
    factoryId,
    linearIssueLinking: true,
    pipelineId: "pipeline",
    repositoryOptions: [{ fullName: "acme/app", id: "repo-1" }],
    stageOptions: [{ description: "", id: "stage-1", name: "Build", position: 1, slug: "build" }],
  }),
}));

setUpOverlayDom();

const settle = () =>
  act(async () => {
    await vi.dynamicImportSettled();
    await new Promise(setImmediate);
  });

const pages = {
  board: { browses: true, pathname: "/w/acme", scoped: true },
  factory: { browses: false, pathname: "/w/acme/factory", scoped: true },
  inbox: { browses: false, pathname: "/w/acme/inbox", scoped: true },
  sessions: { browses: true, pathname: "/w/acme/sessions", scoped: true },
  settings: { browses: false, pathname: "/w/acme/settings", scoped: false },
};
type Scenario = {
  /** The factory a person picks when the dialog does not name one. */
  choice: number;
  factories: FactorySelectionOption[];
  opensFrom: "header" | "link";
  page: keyof typeof pages;
  /** The factory in view, or what is in view instead. */
  view: number | "all" | "unavailable";
};
const scenario: fc.Arbitrary<Scenario> = fc
  .record({
    archived: fc.nat({ max: 1 }),
    choice: fc.nat({ max: 3 }),
    defaultFactory: fc.nat({ max: 3 }),
    opensFrom: fc.constantFrom("header" as const, "link" as const),
    page: fc.constantFrom(...(Object.keys(pages) as Scenario["page"][])),
    size: fc.integer({ max: 4, min: 1 }),
    view: fc.oneof(
      { arbitrary: fc.nat({ max: 4 }), weight: 3 },
      { arbitrary: fc.constantFrom("all" as const, "unavailable" as const), weight: 2 },
    ),
  })
  .map(({ archived, choice, defaultFactory, size, view, ...rest }) => ({
    ...rest,
    choice: choice % size,
    factories: Array.from({ length: size + archived }, (_, index) => ({
      canManage: true,
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      isDefault: index === defaultFactory % size,
      name: `Factory ${index + 1}`,
      status: index < size ? ("active" as const) : ("archived" as const),
    })),
    view: typeof view === "number" ? view % (size + archived) : view,
  }));

async function openPage({ factories, opensFrom, page: name, view }: Scenario) {
  cleanup();
  localStorage.clear();
  resetSessionRepositoryCacheForTests();
  server.createSessionFromClient.mockReset().mockReturnValue(new Promise(() => undefined));
  server.loadSessionCreationFactoriesFromClient
    .mockReset()
    .mockResolvedValue(factories.filter(({ status }) => status === "active"));
  vi.stubGlobal("fetch", async () =>
    Response.json({ definitionDigest: "d".repeat(64), options: [] }),
  );
  const { pathname, scoped } = pages[name];
  const request = typeof view === "number" ? factories[view]!.id : view;
  const query = new URLSearchParams(scoped ? { factory: request } : {});
  if (opensFrom === "link") query.set("create", "1");
  Object.assign(page, { pathname, search: query.toString() });
  const scope: WorkspaceScope = !scoped
    ? { kind: "global" }
    : typeof view === "number"
      ? { factory: factories[view]!, kind: "factory" }
      : { kind: view };
  render(
    <OverlayProvider>
      <ShellHeader
        canManageFactoryDefinition
        factories={factories}
        onboarding={null}
        viewerAvatarUrl={null}
        viewerEmail={null}
        viewerId="user-1"
        workspace={{ id: "workspace-1", name: "Acme", slug: "acme" }}
        workspaceAvatarUrl={null}
      >
        <WorkspaceScopeHandoff
          snapshot={{
            factories,
            locationKey: workspaceScopeLocationKey(pathname, scoped ? request : undefined),
            picker: "header",
            resetParams: [],
            scope,
            viewerId: "user-1",
            workspaceId: "workspace-1",
          }}
        />
      </ShellHeader>
    </OverlayProvider>,
  );
  await settle();
}

const dialog = () => document.querySelector("[role='dialog']");
async function start() {
  fireEvent.click(dialog()!.querySelector("button[type='submit']")!);
  await settle();
}
const requested = () =>
  server.createSessionFromClient.mock.calls.map(([{ factoryId }]) => factoryId);

describe("the factory a new session starts in", () => {
  // Fix: 77f2f29c (#742)
  it("is the active factory in view, else the only active one of a page that shows all, else one the person picks, from the header and from a create=1 link", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (given) => {
        await openPage(given);
        const active = given.factories.filter(({ status }) => status === "active");
        const showsAll = !pages[given.page].scoped || given.view === "all";
        const viewed =
          !showsAll && typeof given.view === "number" ? given.factories[given.view] : undefined;
        const implied =
          viewed?.status === "active"
            ? viewed.id
            : showsAll && active.length === 1
              ? active[0]!.id
              : null;

        if (given.opensFrom === "header") {
          fireEvent.click(document.querySelector("header button[aria-label='New session']")!);
          await settle();
        } else {
          // A link opens the dialog only on a list of sessions with somewhere to create one.
          const opens = pages[given.page].browses && (showsAll || viewed?.status === "active");
          expect(dialog() !== null).toBe(opens);
          if (!opens) return;
        }

        fireEvent.change(document.querySelector("#session-prompt")!, {
          target: { value: "Fix the build" },
        });
        await settle();
        await start();
        expect(requested()).toEqual(implied ? [implied] : []);
        if (implied) return;

        fireEvent.click(document.querySelector("#session-factory")!);
        await settle();
        const { id, name } = active[given.choice]!;
        fireEvent.click(screen.getByRole("option", { name }));
        await settle();
        await start();
        expect(requested()).toEqual([id]);
      }),
      { numRuns: 30 },
    );
  });

  // Fix: 77f2f29c (#742)
  it("is the active factory in view for every create=1 link to the Board or the Sessions list", async () => {
    const link = scenario
      .filter(({ factories, view }) => typeof view === "number" && factories.length > 1)
      .chain((given) =>
        fc.constantFrom("board" as const, "sessions" as const).map((name) => ({
          ...given,
          opensFrom: "link" as const,
          page: name,
        })),
      );
    await fc.assert(
      fc.asyncProperty(link, async (given) => {
        await openPage(given);
        const viewed = given.factories[given.view as number]!;
        expect(dialog() !== null).toBe(viewed.status === "active");
        if (!dialog()) return;
        fireEvent.change(document.querySelector("#session-prompt")!, {
          target: { value: "Fix the build" },
        });
        await settle();
        await start();
        expect(requested()).toEqual([viewed.id]);
      }),
      { numRuns: 15 },
    );
  });
});
