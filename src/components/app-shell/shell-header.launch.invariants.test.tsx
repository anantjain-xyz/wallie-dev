// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShellHeader } from "@/components/app-shell/shell-header";
import { sessionLaunchHref } from "@/components/app-shell/shell-navigation";
import {
  matchWorkspaceLocation,
  resolveWorkspaceScope,
  workspaceScopeLocationKey,
} from "@/components/app-shell/workspace-location";
import { WorkspaceScopeHandoff } from "@/components/app-shell/workspace-scope-context";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const mocked = vi.hoisted(() => ({
  options: vi.fn(async () => undefined),
  replace: vi.fn(),
  url: new URL("https://wallie.test/w/acme"),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => mocked.url.pathname,
  useRouter: () => ({
    prefetch: vi.fn(),
    push: vi.fn(),
    refresh: vi.fn(),
    replace: mocked.replace,
  }),
  useSearchParams: () => mocked.url.searchParams,
}));
vi.mock("@/features/sessions/create-session-dialog", () => ({
  CreateSessionDialog: ({ onClose, open }: { onClose: () => void; open: boolean }) =>
    open ? <button onClick={() => onClose()}>Cancel session</button> : null,
  preloadSessionRepositories: mocked.options,
}));

setUpOverlayDom();
beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());

async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) await new Promise((done) => setImmediate(done));
  });
}

async function openPage(href: string, factories: FactorySelectionOption[]) {
  cleanup();
  mocked.replace.mockClear();
  mocked.options.mockClear();
  mocked.url = new URL(href, "https://wallie.test");
  const { pathname, searchParams } = mocked.url;
  const request = searchParams.get("factory") ?? undefined;
  const location = matchWorkspaceLocation(pathname, "acme");
  render(
    <OverlayProvider>
      <ShellHeader
        factories={factories}
        onboarding={null}
        viewerAvatarUrl={null}
        viewerEmail={null}
        viewerId="viewer"
        workspace={{ id: "workspace", name: "Acme", slug: "acme" }}
        workspaceAvatarUrl={null}
      >
        <WorkspaceScopeHandoff
          snapshot={{
            factories: factories.filter(({ status }) => status === "active"),
            locationKey: workspaceScopeLocationKey(pathname, request),
            picker: "header",
            scope: resolveWorkspaceScope(location, factories, request),
            viewerId: "viewer",
            workspaceId: "workspace",
          }}
        />
      </ShellHeader>
    </OverlayProvider>,
  );
  await settle();
}

const word = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);
const launchParams = ["create", "returnTo", "workflowActivation"];
/** A page of the workspace: any path below it, query and anchor. */
const origin = fc.record({
  hash: fc.option(word, { nil: "" }),
  path: fc.array(word, { maxLength: 3 }),
  query: fc.uniqueArray(fc.tuple(fc.oneof(word, fc.constantFrom(...launchParams)), word), {
    maxLength: 3,
    selector: ([name]) => name,
  }),
});
const elsewhere = fc.oneof(
  word.map((slug) => `/w/other-${slug}/sessions`),
  word.map((path) => `/w/acme-${path}`),
  word.map((host) => `https://${host}.example/w/acme`),
  word.map((host) => `//${host}.example/w/acme`),
  word.map((host) => `/\\${host}.example/w/acme`),
  word.map((path) => `/w/acme/../${path}`),
  word.map((path) => `/w/acme/..%2f${path}`),
  word.map((path) => `/w/acme/%5C${path}`),
  word,
  fc.constant(""),
);

const active = (id: string): FactorySelectionOption => ({
  canManage: true,
  id,
  isDefault: false,
  name: id,
  status: "active",
});

describe("launching a session from another page", () => {
  // Fix: 9b1ae914 (#815)
  it("returns on Cancel to the workspace page it was launched from, and to no address outside the workspace", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof({ arbitrary: origin, weight: 2 }, { arbitrary: elsewhere, weight: 1 }),
        async (from) => {
          const inside = typeof from !== "string";
          const page = inside ? ["/w/acme", ...from.path].join("/") : "";
          const at = (query: string[][]) =>
            inside
              ? page +
                (query.length ? `?${new URLSearchParams(query)}` : "") +
                (from.hash ? `#${from.hash}` : "")
              : from;
          const sessions = "/w/acme/sessions?factory=factory-1";
          const launch = inside
            ? sessionLaunchHref("acme", "factory-1", at(from.query))
            : // Someone else can write a link the app would never make.
              `${sessions}&create=1&returnTo=${encodeURIComponent(from)}`;
          await openPage(launch, [active("factory-1"), active("factory-2")]);
          await act(async () => fireEvent.click(screen.getByText("Cancel session")));

          const expected = inside
            ? at(from.query.filter(([name]) => !launchParams.includes(name)))
            : sessions;
          expect(mocked.replace.mock.calls.map(([href]) => href)).toEqual([expected]);
          expect(screen.queryByText("Cancel session")).toBeNull();
        },
      ),
      { includeErrorInReport: true, numRuns: 25 },
    );
  });
});

describe("warming the new session form", () => {
  const catalog = fc
    .record({ active: fc.integer({ max: 3, min: 1 }), archived: fc.nat({ max: 2 }) })
    .map((count) => [
      ...Array.from({ length: count.active }, (_, index) => active(`factory-${index}`)),
      ...Array.from({ length: count.archived }, (_, index) => ({
        ...active(`archived-${index}`),
        status: "archived" as const,
      })),
    ]);
  const page = fc.record({
    all: fc.boolean(),
    path: fc.constantFrom("/w/acme", "/w/acme/sessions", "/w/acme/inbox", "/w/acme/runs"),
  });
  /** All factories is selected, but a new session can only go to one: the case that was missed. */
  const onlyFactory: [FactorySelectionOption[], { all: boolean; path: string }] = [
    [active("factory-0")],
    { all: true, path: "/w/acme/sessions" },
  ];
  /** The factory a new session goes to without asking: the page's own, or the only one there is. */
  const target = (all: boolean, factories: FactorySelectionOption[]) =>
    all && factories.filter(({ status }) => status === "active").length > 1 ? [] : ["factory-0"];

  // Fix: 9140d2c4 (#1198)
  it("fetches the options of the factory a new session would use once the page is idle", async () => {
    await fc.assert(
      fc.asyncProperty(catalog, page, async (factories, { all, path }) => {
        await openPage(`${path}?factory=${all ? "all" : "factory-0"}`, factories);
        expect(mocked.options).not.toHaveBeenCalled();
        act(() => void vi.runAllTimers());
        await settle();
        expect(mocked.options.mock.calls).toEqual(
          target(all, factories).map((factoryId) => [
            { factoryId, userId: "viewer", workspaceId: "workspace" },
          ]),
        );
      }),
      { examples: [onlyFactory], includeErrorInReport: true, numRuns: 20 },
    );
  });

  // Fix: 9140d2c4 (#1198)
  it("checks those options again each time the pointer or focus reaches the button", async () => {
    await fc.assert(
      fc.asyncProperty(
        catalog,
        page,
        fc.array(fc.constantFrom("focus" as const, "pointerEnter" as const), {
          maxLength: 4,
          minLength: 1,
        }),
        async (factories, { all, path }, intents) => {
          await openPage(`${path}?factory=${all ? "all" : "factory-0"}`, factories);
          const button = screen.getByRole("button", { name: "New session" });
          for (const intent of intents) fireEvent[intent](button);
          await settle();
          expect(mocked.options.mock.calls).toEqual(
            intents.flatMap(() =>
              target(all, factories).map((factoryId) => [
                { factoryId, userId: "viewer", workspaceId: "workspace" },
              ]),
            ),
          );
        },
      ),
      { examples: [[...onlyFactory, ["focus"]]], includeErrorInReport: true, numRuns: 20 },
    );
  });
});
