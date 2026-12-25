import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import fc from "fast-check";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  SETTINGS_SECTION_HOMES,
  settingsAnchorHome,
} from "@/features/settings/settings-section-homes";
import {
  browserSpecFiles,
  loadSpecFunctions,
  methodCalls,
  parseSource,
  walkSource,
} from "@/lib/verification/e2e-spec-source.fixtures";
import { workspaceAreaPath } from "@/lib/routes";

/** Lets every settled promise run; anything still waiting after this waits on the outside. */
async function drain() {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
}

const playwright = { expect, test: () => undefined };

describe("interaction benchmark", () => {
  type Handler = (request: object) => void;
  type Measurement = Record<
    | "completedRequestCount"
    | "completedTransferredBytes"
    | "failedRequestCount"
    | "pendingRequestCount"
    | "requestCount",
    number
  >;
  const { measureClickToVisible } = loadSpecFunctions<{
    measureClickToVisible: (
      page: object,
      click: () => Promise<void>,
      visible: () => Promise<void>,
    ) => Promise<Measurement>;
  }>("e2e/interaction-rum.benchmark.spec.ts", ["measureClickToVisible"], {
    "./helpers/auth": {},
    "@playwright/test": playwright,
  });

  // Fix: b3a748df (#414)
  it("a measurement ends with every request counted, whichever requests are still open", async () => {
    const request = fc.record({
      bytes: fc.nat({ max: 5_000 }),
      ends: fc.constantFrom("during the click", "while trailing"),
      outcome: fc.oneof(
        { arbitrary: fc.constant("open" as const), weight: 2 },
        fc.constantFrom("finished" as const, "failed" as const),
      ),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(request, { maxLength: 12, minLength: 1 }), async (plan) => {
        const handlers = new Map<string, Set<Handler>>();
        const emit = (event: string, value: object) =>
          handlers.get(event)?.forEach((handler) => handler(value));
        const never = new Promise<never>(() => undefined);
        const requests = plan.map(({ bytes, ends, outcome }) => {
          const ended = outcome === "open" ? never : Promise.resolve();
          return {
            ends,
            outcome,
            request: {
              // A streamed response has headers at once and a body that may never finish.
              response: async () => ({ finished: () => ended }),
              sizes: async () => {
                await ended;
                return {
                  requestBodySize: 0,
                  requestHeadersSize: 0,
                  responseBodySize: bytes,
                  responseHeadersSize: 0,
                };
              },
            },
          };
        });
        const end = (moment: string) => {
          for (const { ends, outcome, request } of requests) {
            if (ends !== moment || outcome === "open") continue;
            emit(outcome === "finished" ? "requestfinished" : "requestfailed", request);
          }
        };
        const page = {
          evaluate: async (read: (start: number) => number, start: number) => read(start),
          off: (event: string, handler: Handler) => handlers.get(event)?.delete(handler),
          on: (event: string, handler: Handler) =>
            handlers.set(event, (handlers.get(event) ?? new Set()).add(handler)),
          waitForTimeout: async () => end("while trailing"),
        };
        let measured: Measurement | undefined;
        void measureClickToVisible(
          page,
          async () => {
            for (const { request } of requests) emit("request", request);
            end("during the click");
          },
          async () => undefined,
        ).then((result) => {
          measured = result;
        });
        await drain();

        const count = (outcome: string) => plan.filter((item) => item.outcome === outcome).length;
        expect(measured).toMatchObject({
          completedRequestCount: count("finished"),
          completedTransferredBytes: plan
            .filter((item) => item.outcome === "finished")
            .reduce((total, item) => total + item.bytes, 0),
          failedRequestCount: count("failed"),
          pendingRequestCount: count("open"),
          requestCount: plan.length,
        });
      }),
      { examples: [[[{ bytes: 1, ends: "while trailing", outcome: "open" }]]], numRuns: 60 },
    );
  });
});

describe("Data health controls", () => {
  type Listener = (response: object) => boolean;
  const { confirmProjection } = loadSpecFunctions<{
    confirmProjection: (page: object, label: string) => Promise<void>;
  }>("e2e/factory-overview.spec.ts", ["confirmProjection"], {
    "./helpers/auth": {},
    "./helpers/factory-analytics": {},
    "@playwright/test": playwright,
  });

  // Fix: fe83e230 (#1200)
  it("confirming any projection action returns only once its own control request is answered", async () => {
    const otherAnswer = fc.constantFrom(
      { method: "GET", path: "/projection-control" },
      { method: "POST", path: "/projection-status" },
      { method: "GET", path: "/analytics" },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("Pause data updates", "Resume data updates", "Rebuild data"),
        fc.array(otherAnswer, { maxLength: 4 }),
        fc.array(otherAnswer, { maxLength: 4 }),
        async (label, before, after) => {
          const waiting: { accepts: Listener; resolve: (response: object) => void }[] = [];
          const clicks: string[] = [];
          const answer = async ({ method, path }: { method: string; path: string }) => {
            const response = {
              ok: () => true,
              request: () => ({ method: () => method }),
              url: () => `http://localhost/api/factories/${randomUUID()}${path}`,
            };
            for (const { accepts, resolve } of waiting) if (accepts(response)) resolve(response);
            await drain();
          };
          const page = {
            getByRole: (scope: string) => ({
              getByRole: (_: string, { name }: { name: string }) => ({
                click: async () => void clicks.push(`${scope}: ${name}`),
              }),
            }),
            waitForResponse: (accepts: Listener) =>
              new Promise((resolve) => waiting.push({ accepts, resolve })),
          };
          let returned = false;
          void confirmProjection(page, label).then(() => {
            returned = true;
          });
          await drain();
          for (const response of before) await answer(response);
          expect(clicks).toEqual([`region: ${label}`, `alertdialog: ${label}`]);
          expect(returned).toBe(false);
          await answer({ method: "POST", path: "/projection-control" });
          expect(returned).toBe(true);
          for (const response of after) await answer(response);
        },
      ),
      { numRuns: 30 },
    );
  });
});

/** Source text with every `${...}` standing for any text. */
function hrefPattern(node: ts.Node): RegExp | null {
  const anything = "\\S*";
  const exact = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  if (ts.isRegularExpressionLiteral(node)) {
    return new RegExp(node.text.slice(1, node.text.lastIndexOf("/")), "u");
  }
  if (ts.isStringLiteralLike(node)) return new RegExp(`^${exact(node.text)}$`, "u");
  if (!ts.isTemplateExpression(node)) return null;
  const spans = node.templateSpans.map((span) => anything + exact(span.literal.text));
  return new RegExp(`^${exact(node.head.text)}${spans.join("")}$`, "u");
}

describe("destinations the browser specs expect", () => {
  // Fix: 4fc30fdf (#1226)
  it("every Settings or Workspace href a spec expects is one the current route helpers can produce, outside the named exceptions", () => {
    /** Stale today: Connect GitHub and Sandbox connections link to Workspace → Integrations. */
    const stale = [
      "e2e/factory-qualification.spec.ts › `${settings}?category=integrations&factory=${pipeline.factory_id}#github`",
      "e2e/factory-qualification.spec.ts › `${settingsPath}#sandbox`",
    ];
    const produced = new Set<string>([workspaceAreaPath("northwind")]);
    const queries = ["", "provider=codex", `factory=${randomUUID()}`, "oauthView=history"];
    for (const anchor of Object.keys(SETTINGS_SECTION_HOMES)) {
      for (const [canManage, isOwner] of [
        [true, true],
        [true, false],
        [false, false],
      ] as const) {
        for (const query of queries) {
          const home = settingsAnchorHome(`#${anchor}`, {
            canManage,
            defaultFactoryId: randomUUID(),
            isOwner,
            query: new URLSearchParams(query),
            workspaceSlug: "northwind",
          });
          if (home) produced.add(home.href);
        }
      }
    }
    const unknown: string[] = [];
    let checked = 0;
    for (const file of browserSpecFiles()) {
      for (const { call } of methodCalls(parseSource(file), ["toHaveAttribute"])) {
        const [name, value] = call.arguments;
        if (!name || !value || !ts.isStringLiteral(name) || name.text !== "href") continue;
        const text = value.getText();
        if (!/settings|workspace\/|\/workspace/iu.test(text.replace(/\$\{workspacePath\}/gu, ""))) {
          continue;
        }
        const pattern = hrefPattern(value);
        const key = `${file} › ${text}`;
        checked++;
        if (stale.includes(key) || (pattern && [...produced].some((href) => pattern.test(href)))) {
          continue;
        }
        unknown.push(key);
      }
    }
    expect(checked).toBeGreaterThan(8);
    expect(unknown).toEqual([]);
  });
});

describe("signed-in browser state", () => {
  // Fix: 9ddeaab2 (#870)
  it("no browser spec or benchmark writes storage state to a file outside the test's own output folder", () => {
    const written: string[] = [];
    let checked = 0;
    const benchmarks = execFileSync("git", ["ls-files", "scripts/bench"], { encoding: "utf8" })
      .split("\n")
      .filter((file) => /\.[mc]?[jt]s$/u.test(file));
    expect(benchmarks.length).toBeGreaterThan(0);
    for (const file of [...browserSpecFiles(), ...benchmarks]) {
      walkSource(parseSource(file), (node) => {
        if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
        if (node.expression.name.text !== "storageState") return;
        checked++;
        const [options] = node.arguments;
        if (!options || /^\{\s*path:\s*testInfo\.outputPath\(/u.test(options.getText())) return;
        written.push(`${file}: ${node.getText()}`);
      });
    }
    expect(checked).toBeGreaterThan(3);
    expect(written).toEqual([]);
  });
});
