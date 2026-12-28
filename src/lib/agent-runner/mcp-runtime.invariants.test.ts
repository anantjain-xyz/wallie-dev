import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecHandle, SandboxExecOptions } from "@/lib/sandbox/types";

import { ClaudeCodeRunner } from "./claude-code";
import { CodexRunner } from "./codex";
import { OpenCodeRunner } from "./opencode";
import { approvedMcp, codexCredential, collectEvents, findLaunch } from "./runner-launch.fixtures";
import type { AgentRunner } from "./types";

type Interruption = "none" | "abort" | "fails" | "fails after taking effect";

/** Keeps the files on disk, and interrupts the run at one chosen operation. */
class InterruptedSandbox extends FakeSandbox {
  operations = 0;

  constructor(
    private readonly program: string,
    private readonly servers: number,
    private readonly at: number,
    private readonly interruption: Interruption,
    private readonly abort: () => void,
  ) {
    super();
  }

  private async interruptible<T>(work: () => Promise<T>): Promise<T> {
    const interrupted = this.operations++ === this.at;
    if (interrupted && this.interruption === "fails") throw new Error("The provider failed.");
    const value = await work();
    if (interrupted && this.interruption === "abort") this.abort();
    if (interrupted && this.interruption === "fails after taking effect") {
      throw new Error("The provider failed.");
    }
    return value;
  }

  override async exec(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxExecHandle> {
    if (cmd === "rm") {
      for (const path of args.slice(args.indexOf("--") + 1)) this.files.delete(path);
      return super.exec(cmd, args, opts);
    }
    return this.interruptible(async () => {
      const launch = findLaunch([{ args, cmd, opts }], this.program);
      if (launch) this.runCli(launch.argv);
      return super.exec(cmd, args, opts);
    });
  }

  /** What a CLI leaves behind: a readiness marker per server, and its answer. */
  private runCli(argv: string[]) {
    for (const path of [...this.files.keys()]) {
      if (path.endsWith(".mcp.json"))
        this.files.set(`${path}.ready`, { data: Buffer.from("ready\n") });
    }
    const output = argv.indexOf("--output-last-message");
    if (output >= 0) this.files.set(argv[output + 1], { data: Buffer.from("# Deliverable") });
    const names = Array.from({ length: this.servers }, (_, index) => `wallie${index + 1}`);
    this.scriptExec("bash", [
      {
        data: [
          {
            mcp_servers: names.map((name) => ({ name, status: "connected" })),
            subtype: "init",
            tools: names.map((name) => `mcp__${name}__read_item`),
            type: "system",
          },
          { result: "# Deliverable", subtype: "success", type: "result" },
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(""),
        stream: "stdout",
      },
    ]);
  }

  override writeFile(path: string, data: string | Buffer, opts: { mode?: number } = {}) {
    return this.interruptible(() => super.writeFile(path, data, opts));
  }
  override readFile(path: string) {
    return this.interruptible(() => super.readFile(path));
  }
}

const RUNNERS: Record<string, { create: () => AgentRunner; program: string }> = {
  "Claude Code": {
    create: () =>
      new ClaudeCodeRunner({ loadCredential: async () => ({ secret: "anthropic-key" }) }),
    program: "claude",
  },
  Codex: {
    create: () => new CodexRunner({ credential: codexCredential("platform_api_key") }),
    program: "codex",
  },
  OpenCode: {
    create: () => new OpenCodeRunner({ credential: { secret: "zen-key" }, model: "opencode/m" }),
    program: "opencode",
  },
};

async function run(name: string, servers: number, at: number, interruption: Interruption) {
  const { create, program } = RUNNERS[name];
  const controller = new AbortController();
  const sandbox = new InterruptedSandbox(program, servers, at, interruption, () =>
    controller.abort(new Error("Canceled.")),
  );
  const { events } = await collectEvents(create(), sandbox, {
    ...approvedMcp(servers),
    signal: controller.signal,
  });
  return {
    completed: events.some((event) => event.type === "completion" && event.taskComplete),
    left: [...sandbox.files.keys()].filter((path) => /wallie-mcp|\.mcp\.json|\.ready$/.test(path)),
    operations: sandbox.operations,
  };
}

describe("the MCP bridge program, server configurations and readiness markers", () => {
  // Fix: 34a24a89 (#668)
  it.each(Object.keys(RUNNERS))(
    "of a %s run are all gone once it ends, whichever sandbox operation before their removal fails or is canceled",
    async (name) => {
      const clean = await run(name, 2, -1, "none");
      expect(clean.left).toEqual([]);
      expect(clean.operations).toBeGreaterThan(4);
      if (name !== "OpenCode") expect(clean.completed).toBe(true);

      await fc.assert(
        fc.asyncProperty(
          fc.integer({ max: 4, min: 1 }),
          fc.nat({ max: clean.operations + 2 }),
          fc.constantFrom("none", "abort", "fails", "fails after taking effect"),
          async (servers, at, interruption) => {
            expect((await run(name, servers, at, interruption)).left).toEqual([]);
          },
        ),
        { numRuns: 200 },
      );
    },
  );
});
