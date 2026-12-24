import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import fc from "fast-check";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
vi.mock("@octokit/app", () => ({
  App: class {
    octokit = { request };
  },
}));
vi.mock("./config", () => ({ resolveGitHubAppConfig: () => ({}) }));

import { mintSandboxRepositoryToken } from "./sandbox-token";

type Purpose = Parameters<typeof mintSandboxRepositoryToken>[0]["purpose"];
/** Every purpose, and whether trusted publication (never an agent) holds that token. */
const publishes: Record<Purpose, boolean> = {
  checkout: false,
  execution: true,
  "capability-check": false,
  "read-context": false,
  "benchmark-checkout": false,
  "pull-request-read": false,
};
const purposes = Object.keys(publishes) as Purpose[];

const segment = fc.stringMatching(/^[A-Za-z0-9_.-]{1,40}$/);
const tokenRequest = fc.record({
  installationId: fc.integer({ min: 1 }),
  owner: segment,
  repository: segment,
  repositoryId: fc.option(fc.integer({ min: 1 }), { nil: undefined }),
  signalled: fc.boolean(),
});

/** Mints one token per purpose and returns the body of each request GitHub received. */
async function requested(input: {
  installationId: number;
  owner: string;
  repository: string;
  repositoryId: number | undefined;
  signalled: boolean;
}) {
  const bodies: { purpose: Purpose; body: Record<string, unknown> }[] = [];
  for (const purpose of purposes) {
    request.mockReset().mockResolvedValue({ status: 201, data: { token: "minted" } });
    await mintSandboxRepositoryToken({
      installationId: input.installationId,
      repositoryFullName: `${input.owner}/${input.repository}`,
      purpose,
      ...(input.repositoryId === undefined ? {} : { repositoryId: input.repositoryId }),
      ...(input.signalled ? { signal: new AbortController().signal } : {}),
    }).catch((error: Error) => {
      // Purposes that need a numeric identity refuse a bare name before asking GitHub.
      expect(input.repositoryId).toBeUndefined();
      expect(error.message).toContain("numeric repository identity");
    });
    for (const [, body] of request.mock.calls) bodies.push({ purpose, body });
  }
  return bodies;
}

/** The values a purpose expression can take, or "unclassified" when they are not spelled out. */
function possiblePurposes(value: ts.Expression | undefined): string[] {
  if (value && ts.isStringLiteralLike(value)) return [value.text];
  if (value && ts.isConditionalExpression(value))
    return [...possiblePurposes(value.whenTrue), ...possiblePurposes(value.whenFalse)];
  return ["unclassified"];
}

const sourceFiles = ["src", "cloudflare"].flatMap((root) =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((path) => `${root}/${path}`)
    .filter((path) => /\.tsx?$/.test(path) && !/(\.test\.tsx?|\.d\.ts)$|\/tests\//.test(path)),
);

type Call = { arguments: ts.NodeArray<ts.Expression>; file: string; source: ts.SourceFile };
/** Every call in product code whose text mentions `marker`, matched by `matches`. */
function callsWhere(marker: string, matches: (call: ts.CallExpression) => boolean) {
  const calls: Call[] = [];
  for (const file of sourceFiles) {
    const text = readFileSync(file, "utf8");
    if (!text.includes(marker)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && matches(node))
        calls.push({ arguments: node.arguments, file: relative(resolve("."), file), source });
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return calls;
}

/** The initializer of `name` in an object literal argument, or undefined. */
function property(object: ts.Expression | undefined, name: string) {
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
  for (const member of object.properties) {
    if (ts.isShorthandPropertyAssignment(member) && member.name.text === name) return member.name;
    if (ts.isPropertyAssignment(member) && member.name.getText() === name)
      return member.initializer;
  }
  return undefined;
}

describe("installation tokens name one repository and their permissions", () => {
  // Fix: 64bb3455 (#554)
  it("asks GitHub for exactly the named repository and an explicit permission set, for every purpose", async () => {
    await fc.assert(
      fc.asyncProperty(tokenRequest, async (input) => {
        const bodies = await requested(input);
        expect(bodies.length).toBeGreaterThanOrEqual(3);
        for (const { purpose, body } of bodies) {
          expect(body.installation_id).toBe(input.installationId);
          expect([body.repositories, body.repository_ids], purpose).toEqual(
            input.repositoryId === undefined
              ? [[input.repository], undefined]
              : [undefined, [input.repositoryId]],
          );
          // GitHub grants everything the App has when `permissions` is absent.
          expect(Object.keys(body.permissions ?? {}), purpose).toContain("contents");
          for (const name of Object.keys(body.permissions ?? {}))
            expect(["contents", "pull_requests"]).toContain(name);
        }
      }),
    );
  });

  // Fix: 64bb3455 (#554)
  it("names one repository and permissions at every access-token request in src and cloudflare", () => {
    const sites = callsWhere(
      "access_tokens",
      ({ arguments: [route] }) =>
        route !== undefined &&
        ts.isStringLiteralLike(route) &&
        route.text === "POST /app/installations/{installation_id}/access_tokens",
    );
    const mentions = sourceFiles.flatMap(
      (file) => readFileSync(file, "utf8").match(/\/access_tokens/g) ?? [],
    ).length;
    // Every mention of the endpoint is one of the requests classified below.
    expect(sites).toHaveLength(mentions);
    expect(sites.map((site) => site.file)).toContain("src/features/github/sandbox-token.ts");
    const unrestricted = sites.filter(({ arguments: [, options], file, source }) => {
      if (!options || !ts.isObjectLiteralExpression(options)) return true;
      // sandbox-token.ts picks the repository name or id in a conditional spread.
      const text = options.getText(source);
      const oneRepository =
        file === "src/features/github/sandbox-token.ts"
          ? /repositories: \[repository\]/.test(text) && /repository_ids: \[[\w.]+\]/.test(text)
          : /^\[[\w.]+\]$/.test(property(options, "repository_ids")?.getText(source) ?? "");
      return !oneRepository || property(options, "permissions") === undefined;
    });
    expect(unrestricted.map((site) => site.file)).toEqual([]);
  });
});

describe("only trusted publication holds a token that can write", () => {
  // Fix: 4fa14699 (#580)
  it("grants read-only permissions for every purpose except execution", async () => {
    await fc.assert(
      fc.asyncProperty(tokenRequest, async (input) => {
        for (const { purpose, body } of await requested(input)) {
          const levels = Object.values(body.permissions as Record<string, string>);
          expect(new Set(levels), purpose).toEqual(
            new Set([publishes[purpose] ? "write" : "read"]),
          );
        }
      }),
    );
  });

  // Fix: 4fa14699 (#580)
  it("lets no module outside trusted publication ask mintSandboxRepositoryToken for the execution purpose", () => {
    // Publish a checkpoint or a proposal PR themselves; the token never enters an agent sandbox.
    const publishers = [
      "src/lib/pipeline/source-delivery.ts",
      "src/lib/factory-proposals/publication-server.ts",
    ];
    const sites = callsWhere(
      "mintSandboxRepositoryToken",
      (call) => call.expression.getText() === "mintSandboxRepositoryToken",
    );
    expect(sites.map((site) => site.file)).toEqual(
      expect.arrayContaining([
        "src/lib/pipeline/processor.ts",
        "src/lib/sandbox-capabilities/server.ts",
        ...publishers,
      ]),
    );
    // Every other use of the name is its import or its definition, so no call hides behind an alias.
    const uses = sourceFiles.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line.includes("mintSandboxRepositoryToken"))
        .filter(
          (line) =>
            !/^import \{ mintSandboxRepositoryToken \} from |^export async function mint/.test(
              line,
            ),
        ),
    );
    expect(sites).toHaveLength(uses.length);
    const writers = sites.filter(({ arguments: [options] }) =>
      possiblePurposes(property(options, "purpose")).some(
        (value) => !(value in publishes) || publishes[value as Purpose],
      ),
    );
    expect(writers.map((site) => site.file).filter((file) => !publishers.includes(file))).toEqual(
      [],
    );
  });
});
