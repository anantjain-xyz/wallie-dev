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
  it.each(destructiveActions)(
    "keeps the $action confirmation open while pending and after every failure, until success or an idle cancel",
    async ({ action, element, success, trigger }) => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.record({ dismissals: fc.array(dismissal, { maxLength: 3 }), failure }), {
            maxLength: 3,
            minLength: 1,
          }),
          fc.boolean(),
          async (attempts, succeeds) => {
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
              expect(dialog(), "just confirmed").not.toBeNull();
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
        { numRuns: 10 },
      );
    },
  );
});

type Branch = { node: ts.Node; when: ReadonlyMap<string, boolean> };
type CallSite = { labels: Branch[]; place: string; tones: Branch[] | null };

/** Whether two branches can be taken in the same render. */
const together = (a: Branch, b: Branch) =>
  [...a.when].every(([condition, value]) => (b.when.get(condition) ?? value) === value);

/** The constant a name refers to: the innermost declaration around the reference. */
function constantNamed(reference: ts.Identifier): ts.Expression | undefined {
  for (let scope: ts.Node = reference.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      if (!(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
      for (const { initializer, name } of statement.declarationList.declarations)
        if (ts.isIdentifier(name) && name.text === reference.text) return initializer;
    }
  }
  return undefined;
}

/** Every expression a node can evaluate to, with the conditions that select it. */
function branches(node: ts.Node, when: Branch["when"] = new Map()): Branch[] {
  const properties = (object: ts.Expression, name?: string) =>
    branches(object, when).flatMap((branch) => {
      if (!ts.isObjectLiteralExpression(branch.node)) return [branch];
      return branch.node.properties
        .filter((property) => name === undefined || property.name?.getText() === name)
        .flatMap((property) =>
          ts.isPropertyAssignment(property)
            ? branches(property.initializer, branch.when)
            : [{ node: property, when: branch.when }],
        );
    });
  if (ts.isJsxExpression(node) && node.expression) return branches(node.expression, when);
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    return branches(node.expression, when);
  if (ts.isConditionalExpression(node)) {
    const condition = node.condition.getText();
    return [
      ...branches(node.whenTrue, new Map(when).set(condition, true)),
      ...branches(node.whenFalse, new Map(when).set(condition, false)),
    ];
  }
  if (ts.isElementAccessExpression(node)) return properties(node.expression);
  if (ts.isPropertyAccessExpression(node)) return properties(node.expression, node.name.text);
  const constant = ts.isIdentifier(node) ? constantNamed(node) : undefined;
  return constant ? branches(constant, when) : [{ node, when }];
}

/** The text a branch starts with, or null when the source does not spell it out. */
function spelledOut({ node }: Branch) {
  if (ts.isStringLiteralLike(node)) return node.text;
  return ts.isTemplateExpression(node) ? node.head.text : null;
}

/** Every `<DestructiveConfirmationDialog>` in the app. */
function confirmationCallSites(): CallSite[] {
  const sourceDirectory = join(process.cwd(), "src");
  const sites: CallSite[] = [];
  for (const file of readdirSync(sourceDirectory, { encoding: "utf8", recursive: true })) {
    if (!file.endsWith(".tsx") || file.endsWith(".test.tsx")) continue;
    const text = readFileSync(join(sourceDirectory, file), "utf8");
    if (!text.includes("<DestructiveConfirmationDialog")) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    (function visit(node: ts.Node) {
      ts.forEachChild(node, visit);
      if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
      if (node.tagName.getText() !== "DestructiveConfirmationDialog") return;
      const attribute = (name: string) => {
        const found = node.attributes.properties.find(
          (property) => ts.isJsxSpreadAttribute(property) || property.name.getText() === name,
        );
        if (!found) return null;
        return branches(ts.isJsxAttribute(found) ? (found.initializer ?? found) : found);
      };
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      sites.push({
        // Without a label there is no confirm button to style.
        labels: (attribute("actionLabel") ?? [{ node, when: new Map() }]).filter(
          (label) => label.node.kind !== ts.SyntaxKind.NullKeyword,
        ),
        place: `src/${file}:${line}`,
        tones: attribute("actionTone"),
      });
    })(source);
  }
  return sites;
}

/** Actions that put something into service. None of them deletes, revokes or discards anything. */
const CONSTRUCTIVE =
  /^(activate|adopt|create|enable|open|publish|queue|restore|start|verify|retry pull request)\b/i;
/** Actions that end, withdraw or overwrite something: content, access, progress or unsaved edits. */
const REMOVING =
  /^(archive|delete|disable|discard|disconnect|dismiss|erase|forget|leave|pause|release|remove|revoke|stop|unlink|analyze again|apply retention limits|change repository|mark for archive|retry cleanup)\b/i;
/** Labels the rule is not applied to. */
const UNDECIDED = new Map([
  ["Mark ready", "danger on main although it removes nothing: a live violation of the rule"],
  ["Roll back", "#970 deliberately kept it red although existing sessions keep their revision"],
]);

describe("confirmation tone invariants", () => {
  // Fix: d8d64df8 (#970)
  it("signals danger at every call site exactly when its action takes something away, except Mark ready and Roll back", () => {
    const sites = confirmationCallSites();
    expect(sites.length).toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const { labels, place, tones } of sites)
      for (const label of labels) {
        const text = spelledOut(label);
        if (text !== null && UNDECIDED.has(text)) continue;
        const constructive = text !== null && CONSTRUCTIVE.test(text);
        if (text === null || constructive === REMOVING.test(text)) {
          wrong.push(`${place} cannot classify ${text ?? label.node.getText()}`);
          continue;
        }
        const expected = constructive ? "primary" : "danger";
        const shown = tones?.filter((tone) => together(label, tone)).map(spelledOut) ?? ["danger"];
        for (const tone of shown)
          if (tone !== expected) wrong.push(`${place} shows ${text} as ${tone}, not ${expected}`);
      }
    expect(wrong).toEqual([]);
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
