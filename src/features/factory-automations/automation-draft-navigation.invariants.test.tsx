// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runWorkspaceGuardedNavigation } from "@/components/app-shell/workspace-navigation-guard";
import { PortalRootProvider } from "@/components/ui/portal-root";
import type { AutomationSetupOptions } from "@/lib/factory-automations/operator-contracts";

import { AutomationDraftNavigation } from "./automation-draft-navigation";
import { AutomationEditor } from "./automation-editor";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));

const id = (n: number) => `66410000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const setup: AutomationSetupOptions = {
  assignment: {
    agentName: "Reviewer",
    definitionDigest: "a".repeat(64),
    definitionRevisionId: id(1),
    agentId: id(2),
    executionGrant: { id: id(3), version: 1 },
    servicePrincipalId: id(4),
    budgetPayerMemberId: id(5),
    credentialBindingId: id(6),
  },
  repositories: [],
  workflows: [],
};
const page = "http://localhost:3000/w/example/automations?automation=rule";
const entries = {
  back: "http://localhost:3000/w/example/settings",
  draft: page,
  forward: "http://localhost:3000/w/example/automations?automation=another",
};
type Key = keyof typeof entries;

/** The Navigation API over three entries; jsdom has none. */
function browserHistory() {
  const history = Object.assign(new EventTarget(), {
    currentEntry: { key: "draft" as Key, url: entries.draft },
    traverseTo(key: Key) {
      const done = Promise.resolve().then(() => commit(key));
      return { committed: done, finished: done };
    },
  });
  function commit(key: Key) {
    history.currentEntry = { key, url: entries[key] };
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
  /** What the browser does for Back or Forward, with or without a chance to cancel. */
  function traverse(key: Key, cancelable: boolean) {
    const event = Object.assign(new Event("navigate", { cancelable }), {
      destination: { key, url: entries[key], sameDocument: true },
      navigationType: "traverse",
    });
    if (history.dispatchEvent(event)) commit(key);
  }
  return { history, traverse };
}

const links = ["/w/example/settings", "/w/example/automations?automation=another"];
const navigations = fc.oneof(
  fc.record({ by: fc.constant("link" as const), to: fc.constantFrom(...links) }),
  fc.record({ by: fc.constant("workspace menu" as const), to: fc.constantFrom(...links) }),
  fc.record({
    by: fc.constant("history" as const),
    to: fc.constantFrom("back" as const, "forward" as const),
    cancelable: fc.boolean(),
  }),
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
});

describe("leaving the automation editor in the same tab", () => {
  /** Opens the editor; `leave` starts a navigation and `place` says where the browser is. */
  function open() {
    cleanup();
    push.mockReset();
    const { history, traverse } = browserHistory();
    vi.stubGlobal("navigation", history);
    const view = render(
      <PortalRootProvider>
        <AutomationDraftNavigation>
          <AutomationEditor
            factoryId={id(8)}
            revisionSelected={false}
            setup={setup}
            setupFailed={false}
            workspaceId={id(9)}
            workspaceSlug="example"
          />
          {links.map((href) => (
            <a
              href={href}
              key={href}
              onClick={(event) => {
                // What next/link does with a click that nobody prevented.
                if (event.defaultPrevented) return;
                event.preventDefault();
                push(href);
              }}
            >
              {href}
            </a>
          ))}
        </AutomationDraftNavigation>
      </PortalRootProvider>,
    );
    const name = () =>
      screen.getByRole<HTMLInputElement>("textbox", { name: "Automation name", hidden: true });
    return {
      view,
      name,
      edit: (value: string) => fireEvent.change(name(), { target: { value } }),
      leave: (navigation: typeof navigations extends fc.Arbitrary<infer T> ? T : never) =>
        act(async () => {
          if (navigation.by === "link") fireEvent.click(screen.getByText(navigation.to));
          else if (navigation.by === "history") traverse(navigation.to, navigation.cancelable);
          else runWorkspaceGuardedNavigation(() => push(navigation.to));
        }),
      place: () => push.mock.lastCall?.[0] ?? history.currentEntry.key,
      warnsOnUnload: () => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      },
    };
  }
  const answer = (name: string) =>
    act(async () => void fireEvent.click(screen.getByRole("button", { name })));

  // Fix: ff0c2ff4 (#824)
  it("by a link, the workspace menu, Back or Forward keeps an edited draft and its page until the manager discards it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Za-z ]{1,20}$/),
        fc.array(navigations, { maxLength: 2 }),
        navigations,
        async (draft, kept, discarded) => {
          const editor = open();
          editor.edit(`Draft ${draft}`);
          for (const navigation of kept) {
            await editor.leave(navigation);
            expect([editor.place(), editor.name().value]).toEqual(["draft", `Draft ${draft}`]);
            await answer("Keep editing");
            expect([editor.place(), editor.name().value]).toEqual(["draft", `Draft ${draft}`]);
            expect(editor.warnsOnUnload()).toBe(true);
          }
          await editor.leave(discarded);
          expect([editor.place(), editor.name().value]).toEqual(["draft", `Draft ${draft}`]);
          await answer("Discard changes");
          expect(editor.place()).toBe(discarded.to);
          editor.view.unmount();
        },
      ),
      { numRuns: 16 },
    );
  });

  // Fix: ff0c2ff4 (#824)
  it("by closing or reloading the tab is warned about exactly while the draft has edits", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), navigations, async (edited, navigation) => {
        const editor = open();
        if (edited) editor.edit("Draft");
        expect(editor.warnsOnUnload()).toBe(edited);
        await editor.leave(navigation);
        expect(editor.place()).toBe(edited ? "draft" : navigation.to);
        editor.view.unmount();
      }),
      { numRuns: 15 },
    );
  });
});
