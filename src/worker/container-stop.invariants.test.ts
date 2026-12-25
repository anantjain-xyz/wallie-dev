import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = process.cwd();
const image = readFileSync(join(root, "docker/worker.Dockerfile"), "utf8");
const command = JSON.parse(/^CMD (\[.*\])$/m.exec(image)![1]!) as string[];
const stopSignal = (/^STOPSIGNAL (\w+)$/m.exec(image)?.[1] ?? "SIGTERM") as NodeJS.Signals;

/** Stands in for the daemon: a job is still running when the stop signal arrives. */
const daemon = `
  import { writeFileSync } from "node:fs";
  const job = setTimeout(() => undefined, 20_000);
  process.on("SIGTERM", () => {
    setTimeout(() => {
      writeFileSync("job-finished", "");
      clearTimeout(job);
    }, 50);
  });
  console.log("daemon " + process.pid);
`;

let app: string;
beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), "wallie-container-"));
  mkdirSync(join(app, "src/worker"), { recursive: true });
  writeFileSync(join(app, "src/worker/index.ts"), daemon);
  copyFileSync(join(root, "package.json"), join(app, "package.json"));
  for (const shared of ["node_modules", "scripts"])
    symlinkSync(join(root, shared), join(app, shared));
});
afterEach(() => rmSync(app, { force: true, recursive: true }));

describe("stopping the worker container", () => {
  // Fix: 88621eb0 (#443)
  it("signals the daemon itself, which finishes its running job before the container's process ends", async () => {
    const { HOME, PATH } = process.env;
    const container = spawn(command[0]!, command.slice(1), {
      cwd: app,
      env: { HOME, NODE_ENV: "production", PATH },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    container.stderr.on("data", (chunk) => (output += chunk));
    container.stdout.on("data", (chunk) => {
      const started = /daemon \d+\n/.test(output);
      output += chunk;
      // Docker signals only the first process and ends the container when that process exits.
      if (!started && /daemon \d+\n/.test(output)) container.kill(stopSignal);
    });
    const ended = new Promise((resolve) => {
      container.on("exit", (code) =>
        resolve({
          code,
          daemon: /daemon (\d+)/.exec(output)?.[1],
          jobFinished: existsSync(join(app, "job-finished")),
        }),
      );
    });

    expect(await ended, output).toEqual({
      code: 0,
      daemon: String(container.pid),
      jobFinished: true,
    });
  }, 30_000);
});
