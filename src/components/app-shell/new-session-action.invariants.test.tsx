// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  preloadCreateSessionDialog,
  type CreateSessionDialogPreloadState,
} from "@/components/app-shell/new-session-action";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";

type DialogModule = typeof import("@/features/sessions/create-session-dialog");

setUpOverlayDom();
afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock("@/features/sessions/create-session-dialog");
  vi.resetModules();
});

const formModule = {
  CreateSessionDialog: ({ open }: { open: boolean }) =>
    open ? <form aria-label="Session form" /> : null,
  preloadSessionRepositories: async () => undefined,
};
const viewer = { userId: "user", workspaceId: "workspace" };

/** Loads the shell's code afresh, with `download` in place of the dialog's code. */
async function freshShell(download: () => Promise<unknown>) {
  vi.resetModules();
  vi.doMock("@/features/sessions/create-session-dialog", download);
  const shell = await import("@/components/app-shell/new-session-action");
  const { OverlayProvider } = await import("@/components/ui/overlay-provider");
  const Dialog = shell.LazyCreateSessionDialog;
  return {
    dialog: (
      <OverlayProvider>
        <Dialog
          creationContextKey="context"
          creationScope={{ kind: "all" }}
          launchKey="launch"
          onClose={() => undefined}
          onPreviewChange={() => undefined}
          open
          {...viewer}
        />
      </OverlayProvider>
    ),
    preload: () => shell.preloadCreateSessionDialog(viewer),
  };
}

const form = () => document.querySelector("form[aria-label='Session form']");
const alert = () => document.querySelector("[role='dialog'] [role='alert']");
const loading = () => document.querySelector("[aria-busy='true']");
/** Lets React and pending promises finish without moving the clock. */
async function settle() {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((done) => setImmediate(done));
}

/**
 * React outside `act`, where it holds a new screen back for 300 ms after a Suspense fallback.
 * It reads `performance.now()`, so the test moves that clock.
 */
function controlReactClock() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let now = 1_000_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  return {
    advance(time: number) {
      now += time;
      vi.advanceTimersByTime(time);
    },
  };
}

async function openOnPage(dialog: ReactNode) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  let seen = false;
  const observer = new MutationObserver(() => (seen ||= loading() !== null));
  observer.observe(document.body, { childList: true, subtree: true });
  root.render(dialog);
  await settle();
  return {
    async close() {
      observer.disconnect();
      root.unmount();
      await settle();
      document.body.replaceChildren();
    },
    sawLoading: () => seen,
  };
}

describe("lazy new session dialog", () => {
  // Fix: 6d8a8ff3 (#578)
  it("shows the form as soon as its code arrives, however long that took", async () => {
    const clock = controlReactClock();
    const wait = fc.oneof(
      { arbitrary: fc.integer({ max: 250, min: 0 }), weight: 3 },
      { arbitrary: fc.integer({ max: 5_000, min: 250 }), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(wait, async (time) => {
        let arrive!: (module: typeof formModule) => void;
        const code = new Promise<typeof formModule>((resolve) => (arrive = resolve));
        const { dialog } = await freshShell(() => code);
        const page = await openOnPage(dialog);
        expect(loading()).not.toBeNull();
        expect(form()).toBeNull();

        clock.advance(time);
        arrive(formModule);
        await import("@/features/sessions/create-session-dialog");
        await settle();
        expect(form()).not.toBeNull();
        expect(loading()).toBeNull();
        await page.close();
      }),
      { includeErrorInReport: true, numRuns: 12 },
    );
  });

  // Fix: 6d8a8ff3 (#578)
  it("never shows the loading state when its code was there before opening", async () => {
    controlReactClock();
    for (const intents of [1, 2, 3]) {
      const { dialog, preload } = await freshShell(async () => formModule);
      for (let intent = 0; intent < intents; intent += 1) preload();
      await import("@/features/sessions/create-session-dialog");
      await settle();
      const page = await openOnPage(dialog);
      expect(form()).not.toBeNull();
      expect(page.sawLoading()).toBe(false);
      await page.close();
    }
  });

  // Fix: 9b1ae914 (#815)
  it("ends every failed download in an error with a retry, and shows the form after the one that succeeds", async () => {
    for (const failures of [0, 1, 2, 3, 4]) {
      cleanup();
      let downloads = 0;
      const { dialog } = await freshShell(async () => {
        downloads += 1;
        if (downloads <= failures) throw new Error("Failed to fetch dynamically imported module");
        return formModule;
      });
      await act(async () => void render(dialog));
      for (let failed = 1; failed <= failures; failed += 1) {
        await act(settle);
        expect(downloads).toBe(failed);
        expect(loading()).toBeNull();
        expect(alert()?.textContent).toMatch(/load/);
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      }
      await act(settle);
      expect(form()).not.toBeNull();
      expect(alert()).toBeNull();
      expect(loading()).toBeNull();
    }
  });
});

describe("preloading the new session dialog", () => {
  // Fix: 9140d2c4 (#1198)
  it("downloads the code until it has it, and asks for the factory's options on every intent", async () => {
    const intent = fc.record({
      factoryId: fc.constantFrom("one", "two", undefined),
      online: fc.boolean(),
      optionsLoad: fc.boolean(),
      thenWait: fc.boolean(),
      userId: fc.constantFrom("ada", "ben"),
    });
    await fc.assert(
      fc.asyncProperty(
        // A second hover over the same factory is the common case.
        fc
          .array(intent, { maxLength: 5, minLength: 1 })
          .map((list) => list.flatMap((entry) => [entry, entry])),
        async (intents) => {
          const state: CreateSessionDialogPreloadState = { module: null };
          const asked: unknown[] = [];
          const expected: unknown[] = [];
          let optionsLoad = true;
          let answer = () => {};
          const load = vi.fn(
            () =>
              new Promise<Pick<DialogModule, "preloadSessionRepositories">>((resolve, reject) => {
                const { online } = current;
                answer = () =>
                  online
                    ? resolve({
                        preloadSessionRepositories: (input) => {
                          asked.push(input);
                          return optionsLoad
                            ? new Promise(() => undefined)
                            : Promise.reject(new Error("Offline"));
                        },
                      })
                    : reject(new Error("Offline"));
              }),
          );

          let current = intents[0]!;
          let downloads = 0;
          let loaded = false;
          let pending: { online: boolean; waiting: unknown[] } | null = null;
          const finish = async () => {
            answer();
            await settle();
            if (pending?.online) expected.push(...pending.waiting);
            loaded ||= pending?.online ?? false;
            pending = null;
          };
          for (current of intents) {
            const { factoryId, online, userId } = current;
            optionsLoad = current.optionsLoad;
            const input = { factoryId, userId, workspaceId: "workspace" };
            preloadCreateSessionDialog(input, { load, state });
            if (!loaded && !pending) {
              downloads += 1;
              pending = { online, waiting: [] };
            }
            if (factoryId) (pending?.waiting ?? expected).push(input);
            expect(load).toHaveBeenCalledTimes(downloads);
            if (current.thenWait) await finish();
          }
          await finish();
          expect(asked).toEqual(expected);
        },
      ),
      { includeErrorInReport: true, numRuns: 60 },
    );
  });
});
