import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const workerEntry = "src/worker/index.ts";
const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: { worker: string };
};

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "wallie-worker-crash-"));
});
afterAll(() => rmSync(directory, { force: true, recursive: true }));

/** Runs the worker's own start command on another entry module. */
function startWorker(entry: string) {
  const [node, ...args] = scripts.worker.split(" ");
  expect(node).toBe("node");
  expect(args.at(-1)).toBe(workerEntry);
  return new Promise<{ code: number | null; stderr: string }>((done, reject) => {
    const child = spawn(process.execPath, [...args.slice(0, -1), entry], {
      cwd: root,
      env: { NODE_ENV: "test", PATH: process.env.PATH },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => done({ code, stderr }));
  });
}

const thrown = {
  "an Error": {
    expected: ["TypeError: crash-7f3a", "at crashSite"],
    source: 'new TypeError("crash-7f3a")',
  },
  "a long Error": {
    expected: ["Error: xxx", "end-of-long-message", "at crashSite"],
    source: 'new Error("x".repeat(300_000) + "end-of-long-message")',
  },
  "a string": { expected: ["crash-7f3a"], source: '"crash-7f3a"' },
  undefined: { expected: ["undefined"], source: "undefined" },
};
const moments = {
  "after start": { dependency: "", entry: "setImmediate(() => crashSite());" },
  "in a floating promise": {
    dependency: "",
    entry: "void Promise.resolve().then(crashSite); setInterval(() => {}, 1000);",
  },
  "while the entry is evaluated": { dependency: "", entry: "crashSite();" },
  "while the module graph loads": { dependency: "crashSite();", entry: "" },
};

describe("worker start command", () => {
  // Fix: 23544aec (#170)
  it.each(Object.entries(moments))(
    "logs a [worker] line with the stack or thrown value and exits 1 for any failure %s",
    async (moment, { dependency, entry }) => {
      const name = moment.replaceAll(" ", "-");
      const results = await Promise.all(
        Object.entries(thrown).map(async ([kind, { expected, source }], index) => {
          const site = `export function crashSite(): void { throw ${source}; }\n`;
          writeFileSync(join(directory, `${name}-${index}-graph.ts`), `${site}${dependency}\n`);
          const path = join(directory, `${name}-${index}.ts`);
          writeFileSync(
            path,
            `import { crashSite } from "./${name}-${index}-graph";\nvoid crashSite;\n${entry}\n`,
          );
          return { expected, kind, ...(await startWorker(path)) };
        }),
      );
      for (const { code, expected, kind, stderr } of results) {
        const report = stderr.slice(stderr.search(/^\[worker\] /m));
        expect(/^\[worker\] /m.test(stderr), `${kind}: ${stderr.slice(0, 200)}`).toBe(true);
        for (const text of expected) expect(report.includes(text), `${kind}: ${text}`).toBe(true);
        expect(code, kind).toBe(1);
      }
    },
    20_000,
  );
});
