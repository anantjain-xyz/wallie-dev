import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

const script = resolve(import.meta.dirname, "../../../scripts/analyze-authenticated-bundle.mjs");
const routes = {
  pipeline: "(pipeline)",
  sessions: "sessions",
  settings: "settings",
  sessionDetail: "sessions/[sessionNumber]",
};
const layout = "[project]/src/app/w/[workspaceSlug]/(app)/layout";

/** The element ids that the create-session dialog has today, as a build writes them. */
const formElements = [
  ...readFileSync(
    resolve(import.meta.dirname, "../../features/sessions/create-session-dialog.tsx"),
    "utf8",
  ).matchAll(/\bid="([\w-]+)"/g),
].map(([, id]) => `e("div",{id:"${id}"})`);

/** What a chunk holds: the create-session form, one of its two markers, its loading skeleton, or none. */
const contents = {
  form: ['"Start a new session"', ...formElements].join(";"),
  other: 'e("section",{id:"session-stage-list"})',
  oneMarker: 'e("label",{htmlFor:"session-prompt"})',
  otherMarker: 'e("div",{id:"session-stages"})',
  skeleton: 'e("p",{children:"Start a new session"});e("div",{className:"animate-pulse"})',
};
type Kind = keyof typeof contents;
type Build = { lazy: Kind[]; routes: Kind[]; shell: Kind[] };
const notForm = fc.constantFrom<Kind>("oneMarker", "other", "otherMarker", "skeleton");
const kind = fc.oneof(fc.constant<Kind>("form"), notForm);
/** Chunks of each route and of the shell, plus the ones loaded later. Some routes or the shell hold the form too early. */
const build: fc.Arbitrary<Build> = fc.record({
  lazy: fc.array(kind, { maxLength: 3 }).map((kinds): Kind[] => [...kinds, "form"]),
  routes: fc.oneof(
    fc.array(notForm, { minLength: 4, maxLength: 4 }),
    fc.array(kind, { minLength: 4, maxLength: 4 }),
  ),
  shell: fc.oneof(
    { arbitrary: fc.array(notForm, { minLength: 1, maxLength: 2 }), weight: 4 },
    { arbitrary: fc.array(kind, { minLength: 1, maxLength: 2 }), weight: 1 },
  ),
});

function analyze({ lazy, routes: pages, shell }: Build) {
  const directory = mkdtempSync(join(tmpdir(), "bundle-"));
  try {
    const chunks = join(directory, ".next/static/chunks");
    mkdirSync(chunks, { recursive: true });
    mkdirSync(join(directory, "scripts"));
    copyFileSync(script, join(directory, "scripts/analyze.mjs"));
    const write = (name: string, holds: Kind) => {
      writeFileSync(join(chunks, `${name}.js`), contents[holds]);
      return `static/chunks/${name}.js`;
    };
    const shellChunks = shell.map((holds, index) => write(`shell-${index}`, holds));
    lazy.forEach((holds, index) => write(`lazy-${index}`, holds));
    Object.entries(routes).forEach(([route, segment], index) => {
      const page = join(directory, ".next/server/app/w/[workspaceSlug]/(app)", segment);
      const manifest = {
        entryJSFiles: { [layout]: shellChunks, page: [write(`page-${route}`, pages[index])] },
      };
      mkdirSync(page, { recursive: true });
      writeFileSync(
        join(page, "page_client-reference-manifest.js"),
        `globalThis.__RSC_MANIFEST = ${JSON.stringify({ [route]: manifest })};`,
      );
    });
    return spawnSync(process.execPath, [join(directory, "scripts/analyze.mjs")], {
      encoding: "utf8",
    });
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

describe("authenticated bundle analyzer", () => {
  // Fix: fea06d7f (#581)
  it("treats exactly the chunks that hold the create-session form as dialog chunks, not those with its loading skeleton", () => {
    fc.assert(
      fc.property(build, (input) => {
        const { status, stderr, stdout } = analyze(input);
        const shellForms = input.shell.flatMap((holds, index) =>
          holds === "form" ? [`static/chunks/shell-${index}.js`] : [],
        );
        // Every route loads the shell, and the analyzer stops at the first route with a dialog chunk.
        const [early] = Object.keys(routes).flatMap((route, index) => {
          const forms = [
            ...(input.routes[index] === "form" ? [`static/chunks/page-${route}.js`] : []),
            ...shellForms,
          ];
          return forms.length > 0 ? [{ forms, route }] : [];
        });
        if (early) {
          const reported = new RegExp(`${early.route} eagerly requests dialog chunks: (.*)`).exec(
            stderr,
          );
          expect(reported?.[1].split(", ").sort(), stderr).toEqual(early.forms.sort());
          return;
        }
        expect(status, stderr).toBe(0);
        const report = JSON.parse(stdout) as {
          createSessionDialog: { asyncChunks: { chunk: string }[] };
        };
        expect(report.createSessionDialog.asyncChunks.map(({ chunk }) => chunk)).toEqual(
          input.lazy.flatMap((holds, index) =>
            holds === "form" ? [`static/chunks/lazy-${index}.js`] : [],
          ),
        );
      }),
      {
        examples: [
          [{ lazy: ["form"], routes: ["other", "other", "other", "other"], shell: ["skeleton"] }],
        ],
        numRuns: 15,
      },
    );
  });
});
