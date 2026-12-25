// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  AutomationDraftNavigation,
  useAutomationDraftNavigation,
} from "@/features/factory-automations/automation-draft-navigation";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

setUpOverlayDom();

type Entry = { key: string; url: string };
const editorUrl = "https://wallie.test/w/acme/automations?automation=rule";
const routeOf = (entry: Entry) => entry.url.split("#", 1)[0];

/** The browser's history: Back and Forward ask the page through `navigate` before they commit. */
class BrowserHistory extends EventTarget {
  currentEntry: Entry;
  constructor(readonly entries: Entry[]) {
    super();
    this.currentEntry = entries.find(({ url }) => url === editorUrl)!;
  }
  traverse(target: Entry) {
    const request = Object.assign(new Event("navigate", { cancelable: true }), {
      destination: { ...target, sameDocument: true },
      navigationType: "traverse",
    });
    if (!this.dispatchEvent(request)) return false;
    this.currentEntry = target;
    this.dispatchEvent(
      Object.assign(new Event("currententrychange"), { navigationType: "traverse" }),
    );
    window.dispatchEvent(new PopStateEvent("popstate"));
    return true;
  }
  traverseTo(key: string) {
    const moved = Promise.resolve().then(() => {
      if (!this.traverse(this.entries.find((entry) => entry.key === key)!))
        throw new DOMException("Prevented", "AbortError");
    });
    return { committed: moved, finished: moved };
  }
}

function Editor() {
  const { setDirty } = useAutomationDraftNavigation();
  return <input aria-label="Name" onChange={() => setDirty(true)} />;
}

/** Shows the page of the current history entry, as the app router does. */
function Pages({ history }: { history: BrowserHistory }) {
  const route = useSyncExternalStore(
    (changed) => {
      history.addEventListener("currententrychange", changed);
      return () => history.removeEventListener("currententrychange", changed);
    },
    () => routeOf(history.currentEntry),
  );
  return route === editorUrl ? (
    <AutomationDraftNavigation>
      <Editor />
    </AutomationDraftNavigation>
  ) : (
    <p>Another page</p>
  );
}

const url = fc.oneof(
  { arbitrary: fc.webPath().map((path) => `https://wallie.test/w/acme${path}`), weight: 2 },
  { arbitrary: fc.uuid().map((id) => `${editorUrl}-${id}`), weight: 1 },
  { arbitrary: fc.uuid().map((id) => `${editorUrl}#${id}`), weight: 1 },
);
const around = fc
  .tuple(fc.array(url, { maxLength: 3 }), fc.array(url, { maxLength: 3, minLength: 1 }))
  .map(([before, after]) =>
    [...before, editorUrl, ...after].map((address, index) => ({ key: `${index}`, url: address })),
  );
const presses = fc.array(fc.record({ leave: fc.boolean(), to: fc.nat() }), {
  maxLength: 4,
  minLength: 1,
});

describe("history traversal guard", () => {
  // Fix: 8e09a647 (#898)
  it("keeps an automation's unsaved edits on screen through any Back or Forward the browser lets a page cancel, until the user discards them", async () => {
    await fc.assert(
      fc.asyncProperty(
        around,
        fc.string({ maxLength: 8 }),
        presses,
        async (entries, draft, moves) => {
          cleanup();
          const history = new BrowserHistory(entries);
          vi.stubGlobal("navigation", history);
          render(
            <OverlayProvider>
              <Pages history={history} />
            </OverlayProvider>,
          );
          const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
          let dirty = draft !== "";
          if (dirty) fireEvent.change(field, { target: { value: draft } });

          for (const { leave, to } of moves) {
            const target = entries[to % entries.length]!;
            const from = history.currentEntry;
            act(() => void history.traverse(target));
            const asks = dirty && routeOf(target) !== editorUrl;
            expect(screen.queryByRole("alertdialog") !== null).toBe(asks);
            expect(history.currentEntry).toBe(asks ? from : target);
            if (asks) {
              expect(field.isConnected).toBe(true);
              expect(field.value).toBe(draft);
              const answer = leave ? "Discard changes" : "Keep editing";
              await act(async () => fireEvent.click(screen.getByRole("button", { name: answer })));
              expect(history.currentEntry).toBe(leave ? target : from);
              dirty = !leave;
            }
            if (routeOf(history.currentEntry) !== editorUrl) return;
            expect(field.isConnected).toBe(true);
            expect(field.value).toBe(draft);
          }
        },
      ),
      { includeErrorInReport: true, numRuns: 30 },
    );
  });
});
