// @vitest-environment jsdom

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CreateSessionDialogLoading } from "@/components/app-shell/new-session-action";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogTrigger,
} from "./alert-dialog";
import { createClassStyler, type Styles } from "./compiled-classes.fixtures";
import { Dialog, DialogContent, DialogTrigger } from "./dialog";
import { renderInPage, setUpOverlayDom } from "./overlay-dom.fixtures";
import { OverlayProvider } from "./overlay-provider";

setUpOverlayDom();
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const kinds = ["alert", "centred", "drawer", "navigation", "sheet"] as const;
type Kind = (typeof kinds)[number];

function modal(kind: Kind, children: ReactNode) {
  const opener = <button type="button">Open</button>;
  if (kind === "alert")
    return (
      <AlertDialog>
        <AlertDialogTrigger asChild>{opener}</AlertDialogTrigger>
        <AlertDialogContent description="Description" title="Title">
          {children}
          <AlertDialogCancel>Cancel</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>
    );
  return (
    <Dialog>
      <DialogTrigger asChild>{opener}</DialogTrigger>
      <DialogContent title="Title" variant={kind === "centred" ? undefined : kind}>
        {children}
      </DialogContent>
    </Dialog>
  );
}

const openDialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]');
const runTimers = () => act(() => vi.advanceTimersByTime(50));

/** What a browser does on Tab: moves focus to the next control unless a handler claimed the key. */
function pressTab(shiftKey: boolean) {
  const active = document.activeElement ?? document.body;
  if (!fireEvent.keyDown(active, { key: "Tab", shiftKey })) return;
  const tabbable = [
    ...document.querySelectorAll<HTMLElement>("a[href], button, input, [tabindex]"),
  ].filter((element) => element.tabIndex >= 0 && !element.matches(":disabled, [hidden]"));
  const position = tabbable.indexOf(active as HTMLElement);
  const next = position === -1 && shiftKey ? tabbable.length - 1 : position + (shiftKey ? -1 : 1);
  act(() => (tabbable[next] ?? document.body).focus());
}

describe("modal focus invariants", () => {
  // Fix: 3beb48a7 (#247)
  it("takes focus on open, keeps it through every Tab sequence and returns it to the opener", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...kinds),
        fc.array(fc.constantFrom("button", "disabled button", "input", "text"), {
          maxLength: 4,
          minLength: 1,
        }),
        fc.array(fc.boolean(), { maxLength: 8, minLength: 1 }),
        (kind, content, tabs) => {
          const children = content.map((item, index) => {
            if (item === "text") return <p key={index}>Text</p>;
            if (item === "input") return <input aria-label={`Field ${index}`} key={index} />;
            return (
              <button disabled={item === "disabled button"} key={index} type="button">
                Control {index}
              </button>
            );
          });
          const view = renderInPage(modal(kind, children), { after: 1, before: 1, depth: 1 });
          const opener = screen.getByRole("button", { name: "Open" });
          opener.focus();
          fireEvent.click(opener);
          runTimers();

          const dialog = openDialog();
          expect(dialog?.contains(document.activeElement)).toBe(true);
          for (const backwards of tabs) {
            pressTab(backwards);
            expect(dialog?.contains(document.activeElement)).toBe(true);
          }

          fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
          runTimers();
          expect(openDialog()).toBeNull();
          expect(document.activeElement).toBe(opener);
          view.unmount();
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 3beb48a7 (#247)
  it("is the only way to be modal: no file outside the shared primitives declares its own", () => {
    const sourceDirectory = join(process.cwd(), "src");
    const handRolled = readdirSync(sourceDirectory, { encoding: "utf8", recursive: true })
      .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
      .filter((file) => !file.startsWith("components/ui/"))
      .filter((file) =>
        /<dialog\b|\saria-modal(=|\s|>)|\srole=\{?["'](alert)?dialog["']/.test(
          readFileSync(join(sourceDirectory, file), "utf8"),
        ),
      );
    expect(handRolled).toEqual([]);
  });
});

/** Whether an element's compiled styles paint its descendants as one layer among its siblings. */
function createsStackingContext(styles: Styles) {
  const positioned = ["absolute", "relative"].includes(styles.position);
  return (
    ["fixed", "sticky"].includes(styles.position) ||
    (positioned && styles["z-index"] !== undefined) ||
    styles.isolation === "isolate" ||
    (styles.opacity !== undefined && styles.opacity !== "100%") ||
    styles.transform !== undefined ||
    styles.filter !== undefined ||
    styles["will-change"] === "transform"
  );
}

describe("modal stacking invariants", () => {
  let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
  beforeAll(async () => {
    styleOf = await createClassStyler();
  });

  const wrapperClass = fc.constantFrom(
    "sticky top-0 z-20",
    "relative z-20",
    "relative isolate",
    "fixed inset-x-0 top-0",
    "opacity-80",
    "blur-sm",
    "will-change-transform",
    "flex min-w-0 items-center",
    "border-b border-border",
  );

  // Fix: dfe28aa0 (#157)
  it("paints above the page: no ancestor of an open dialog or its backdrop traps it in a layer", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...kinds, "new session" as const),
        fc.array(wrapperClass, { maxLength: 4 }),
        (kind, wrappers) => {
          cleanup();
          const control =
            kind === "new session" ? <CreateSessionDialogLoading /> : modal(kind, "Content");
          const view = render(
            <OverlayProvider>
              {wrappers.reduce<ReactNode>(
                (inner, className) => (
                  <div className={className}>{inner}</div>
                ),
                <header className="sticky top-0 z-20">{control}</header>,
              )}
            </OverlayProvider>,
          );
          const opener = screen.queryByRole("button", { name: "Open" });
          if (opener) fireEvent.click(opener);
          runTimers();

          const layers = [openDialog(), document.querySelector(".ui-overlay-backdrop")];
          for (const layer of layers) {
            expect(layer).not.toBeNull();
            const trappedBy: string[] = [];
            for (let node = layer?.parentElement; node; node = node.parentElement)
              if (
                createsStackingContext(
                  styleOf(node.className, { coarsePointer: false, widthRem: 80 }),
                )
              )
                trappedBy.push(node.className);
            expect(trappedBy).toEqual([]);
          }
          view.unmount();
        },
      ),
      { numRuns: 30 },
    );
  });
});
