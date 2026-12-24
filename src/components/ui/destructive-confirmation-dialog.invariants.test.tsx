// @vitest-environment jsdom

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ReactNode } from "react";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DangerZoneSection } from "@/features/settings/danger-zone-section";
import { LeaveWorkspaceSection } from "@/features/settings/leave-workspace-section";
import { LinearKeyControls } from "@/features/settings/linear-key-controls";
import { WorkspaceSecretsPanel } from "@/features/settings/secrets-section";

import { DestructiveConfirmationDialog } from "./destructive-confirmation-dialog";
import { renderInPage, setUpOverlayDom } from "./overlay-dom.fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

setUpOverlayDom();
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const flatPage = { after: 1, before: 1, depth: 0 };
const workspace = { workspaceId: "workspace-1", workspaceName: "Acme", workspaceSlug: "acme" };
const secret = (key: string) => ({
  createdAt: "2026-07-17T12:00:00.000Z",
  createdByMemberId: "member-1",
  id: key,
  key,
  updatedAt: "2026-07-17T12:00:00.000Z",
  valuePreview: "••••1234",
  workspaceId: workspace.workspaceId,
});

type DestructiveAction = {
  action: string;
  element: ReactNode;
  /** The response that completes the action in place, or null when success leaves the page. */
  success: unknown;
  trigger: string;
};

const destructiveActions: DestructiveAction[] = [
  {
    action: "Delete workspace",
    element: <DangerZoneSection canDelete {...workspace} />,
    success: null,
    trigger: "Delete workspace",
  },
  {
    action: "Leave workspace",
    element: <LeaveWorkspaceSection isOwner={false} {...workspace} />,
    success: null,
    trigger: "Leave workspace",
  },
  {
    action: "Remove Linear API key",
    element: (
      <LinearKeyControls
        canManage
        linearSecret={secret("LINEAR_API_KEY")}
        workspaceId={workspace.workspaceId}
      />
    ),
    success: { deletedKey: "LINEAR_API_KEY" },
    trigger: "Remove Linear API key",
  },
  {
    action: "Delete secret",
    element: (
      <WorkspaceSecretsPanel
        canManage
        isLoadingSecrets={false}
        secrets={[secret("DEPLOY_TOKEN")]}
        setFlashMessage={() => {}}
        setSecrets={() => {}}
        workspaceId={workspace.workspaceId}
      />
    ),
    success: { deletedKey: "DEPLOY_TOKEN" },
    trigger: "Delete DEPLOY_TOKEN",
  },
];

const failure = fc.oneof(
  fc.constant("network" as const),
  fc.record({
    body: fc.constantFrom('{"error":"Unavailable"}', "{}", "not json"),
    status: fc.constantFrom(400, 401, 403, 404, 409, 429, 500, 503),
  }),
);
const dismissal = fc.constantFrom("Escape", "cancel", "outside press");

const settle = () => act(async () => vi.advanceTimersByTimeAsync(1));
const dialog = () => screen.queryByRole("alertdialog");

function dismiss(way: string) {
  if (way === "Escape")
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  else if (way === "cancel") fireEvent.click(cancelButton());
  else fireEvent.pointerDown(document.body);
}

function cancelButton() {
  const cancel = dialog()?.querySelector<HTMLButtonElement>("footer button");
  if (!cancel) throw new Error("The confirmation has no cancel button");
  return cancel;
}

describe("destructive confirmation invariants", () => {
  // Fix: 3beb48a7 (#247)
  it("stays open while its action is pending and after every failure, and closes on success or an idle cancel", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...destructiveActions.map(({ action }) => action)),
        fc.array(fc.record({ dismissals: fc.array(dismissal, { maxLength: 3 }), failure }), {
          maxLength: 3,
          minLength: 1,
        }),
        fc.boolean(),
        async (action, attempts, succeeds) => {
          const target = destructiveActions.find((candidate) => candidate.action === action);
          if (!target) throw new Error(`Unknown action ${action}`);
          const { element, success, trigger } = target;
          let respond: (response: Response) => void = () => {};
          let refuse: (reason: Error) => void = () => {};
          vi.stubGlobal(
            "fetch",
            () =>
              new Promise<Response>((resolve, reject) => {
                [respond, refuse] = [resolve, reject];
              }),
          );
          const view = renderInPage(element, flatPage);
          fireEvent.click(screen.getByRole("button", { name: trigger }));
          await settle();
          const typed = dialog()?.querySelector("input");
          if (typed) fireEvent.change(typed, { target: { value: workspace.workspaceName } });
          const confirm = async () => {
            fireEvent.click(screen.getByRole("button", { name: action }));
            await settle();
          };

          for (const attempt of attempts) {
            await confirm();
            for (const way of attempt.dismissals) {
              dismiss(way);
              await settle();
              expect(dialog(), `${way} while pending`).not.toBeNull();
            }
            if (attempt.failure === "network") refuse(new TypeError("Failed to fetch"));
            else respond(new Response(attempt.failure.body, { status: attempt.failure.status }));
            await settle();
            expect(dialog()?.querySelector('[role="alert"]')?.textContent).toMatch(/\S/);
          }

          if (success !== null && succeeds) {
            await confirm();
            respond(Response.json(success));
          } else fireEvent.click(cancelButton());
          await settle();
          expect(dialog()).toBeNull();
          view.unmount();
        },
      ),
      { numRuns: 24 },
    );
  });
});

type CallSite = { labels: string[]; place: string; tone: string | null };

/** Every `<DestructiveConfirmationDialog>` in the app with the action labels its source spells out. */
function confirmationCallSites(): CallSite[] {
  const sourceDirectory = join(process.cwd(), "src");
  const sites: CallSite[] = [];
  for (const file of readdirSync(sourceDirectory, { encoding: "utf8", recursive: true })) {
    if (!file.endsWith(".tsx") || file.endsWith(".test.tsx")) continue;
    const text = readFileSync(join(sourceDirectory, file), "utf8");
    if (!text.includes("<DestructiveConfirmationDialog")) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    const constants = new Map<string, ts.Expression>();
    const elements: (ts.JsxOpeningElement | ts.JsxSelfClosingElement)[] = [];
    (function visit(node: ts.Node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
        constants.set(node.name.text, node.initializer);
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        node.tagName.getText() === "DestructiveConfirmationDialog"
      )
        elements.push(node);
      ts.forEachChild(node, visit);
    })(source);

    /** The strings an expression can evaluate to, through conditionals and local constants. */
    const strings = (node: ts.Node | undefined): string[] => {
      if (!node) return [];
      if (ts.isStringLiteralLike(node)) return [node.text];
      if (ts.isJsxExpression(node)) return strings(node.expression);
      if (ts.isConditionalExpression(node))
        return [...strings(node.whenTrue), ...strings(node.whenFalse)];
      if (ts.isIdentifier(node)) return strings(constants.get(node.text));
      return [];
    };
    for (const element of elements) {
      const attribute = (name: string) =>
        element.attributes.properties.find(
          (property): property is ts.JsxAttribute =>
            ts.isJsxAttribute(property) && property.name.getText() === name,
        )?.initializer;
      const line = source.getLineAndCharacterOfPosition(element.getStart()).line + 1;
      const tones = strings(attribute("actionTone"));
      sites.push({
        labels: strings(attribute("actionLabel")),
        place: `src/${file}:${line}`,
        tone: tones.length > 1 ? "depends" : (tones[0] ?? null),
      });
    }
  }
  return sites;
}

/** Actions that put something into service. None of them deletes, revokes or discards anything. */
const CONSTRUCTIVE = /^(activate|adopt|create|enable|open|publish|queue|start|verify)\b/i;
const REMOVING =
  /^(archive|delete|discard|disconnect|erase|forget|leave|remove|revoke|stop|unlink)\b/i;

describe("confirmation tone invariants", () => {
  // Fix: d8d64df8 (#970)
  it("signals danger at a call site exactly when its action takes something away", () => {
    const sites = confirmationCallSites();
    const every = (pattern: RegExp) =>
      sites.filter(
        ({ labels }) => labels.length > 0 && labels.every((label) => pattern.test(label)),
      );
    expect(every(CONSTRUCTIVE).length).toBeGreaterThan(0);
    expect(every(REMOVING).length).toBeGreaterThan(0);

    expect(every(CONSTRUCTIVE).filter(({ tone }) => tone !== "primary")).toEqual([]);
    expect(every(REMOVING).filter(({ tone }) => tone !== null && tone !== "danger")).toEqual([]);
  });

  // Fix: d8d64df8 (#970)
  it("styles the confirm button by the tone it was given, whatever its label and state", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("danger" as const, "primary" as const, undefined),
        fc.stringMatching(/^[A-Z][a-z]{2,12}( [a-z]{2,8})?$/),
        fc.boolean(),
        fc.boolean(),
        (tone, label, pending, disabled) => {
          const view = renderInPage(
            <DestructiveConfirmationDialog
              actionDisabled={disabled}
              actionLabel={label}
              actionTone={tone}
              description="Description"
              onConfirm={() => {}}
              onOpenChange={() => {}}
              open
              pending={pending}
              pendingLabel="Working…"
              title="Continue?"
            />,
            flatPage,
          );
          const classes = [...(dialog()?.querySelectorAll("footer button") ?? [])].at(
            -1,
          )?.classList;
          expect(classes?.contains("ui-button-danger")).toBe(tone !== "primary");
          expect(classes?.contains("ui-button-primary")).toBe(tone === "primary");
          view.unmount();
        },
      ),
      { numRuns: 20 },
    );
  });
});
