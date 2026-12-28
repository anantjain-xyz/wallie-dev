import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecHandle, SandboxExecOptions } from "@/lib/sandbox/types";

import { CursorRunner, parseCursorStreamJsonLine } from "./cursor";
import { collectEvents, findLaunch, sandboxAt, stdout, transport } from "./runner-launch.fixtures";

const credential = {
  expiresAt: "2027-01-01T00:00:00.000Z",
  generation: "generation-1",
  secret: "cursor-api-key",
  userId: "user-1",
};
const isCli = ({ args }: { args: string[] }) => args.some((arg) => arg.includes("cursor-agent"));
const words = fc
  .array(fc.stringMatching(/^[a-z]{2,8}$/), { maxLength: 4, minLength: 1 })
  .map((parts) => parts.join(" "));
const callEnvelope = fc.record(
  { call_id: fc.constantFrom("call-1", "call-2"), session_id: fc.constant("cursor-session") },
  { requiredKeys: [] },
);

describe("a Cursor tool call", () => {
  // Fix: 133a1387 (#388)
  it("nested under a <name>ToolCall key is reported with that name and its arguments", () => {
    const name = fc.array(fc.stringMatching(/^[a-z]{2,8}$/), { maxLength: 3, minLength: 1 });
    const args = fc.dictionary(
      fc.constantFrom("command", "path", "pattern", "limit", "recursive", "globs"),
      fc.oneof(words, fc.nat(), fc.boolean(), fc.array(words, { maxLength: 3 })),
      { noNullPrototype: true },
    );
    fc.assert(
      fc.property(
        name,
        args,
        callEnvelope,
        fc.constantFrom(undefined, "started", "completed"),
        fc.boolean(),
        (parts, input, envelope, subtype, hasSibling) => {
          const key = `${parts
            .map((part, index) => (index ? part[0].toUpperCase() + part.slice(1) : part))
            .join("")}ToolCall`;
          const events = parseCursorStreamJsonLine(
            JSON.stringify({
              ...envelope,
              call_id: envelope.call_id ?? "call-0",
              subtype,
              tool_call: {
                ...(hasSibling ? { description: "Look at the files" } : {}),
                [key]: { args: input, result: { success: { exitCode: 0 } } },
              },
              type: "tool_call",
            }),
          );
          const use = events.find((event) => event.type === "tool_use");
          expect(use?.tool).toBe(parts.join("-"));
          expect(JSON.parse(use?.input ?? "null")).toEqual(input);
          const result = events.find((event) => event.type === "tool_result");
          expect(result?.tool).toBe(subtype === "completed" ? parts.join("-") : undefined);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("a secret echoed by Cursor", () => {
  const secret = fc
    .tuple(
      fc.string({
        maxLength: 60,
        minLength: 20,
        unit: fc.constantFrom(..."ABCDEFGHJKLMNPQRSTUVWXYZ23456789"),
      }),
      fc.constantFrom("", '+/="\\'),
    )
    .map((parts) => parts.join(""));
  /** Text whose only capital letters belong to the secret, which may sit on a truncation limit. */
  const around = fc.oneof(
    fc.nat({ max: 40 }),
    fc.integer({ max: 520, min: 440 }),
    fc.integer({ max: 4110, min: 3900 }),
  );
  const leaks = (value: unknown, hidden: string) =>
    JSON.stringify(value).replaceAll("[REDACTED]", "").includes(hidden.slice(0, 6));

  type Echo = (text: string) => unknown;
  const tool = (body: unknown, subtype: string) => ({
    call_id: "call-1",
    subtype,
    tool_call: { shellToolCall: body },
    type: "tool_call",
  });
  const ECHOES: Record<string, Echo> = {
    "assistant text": (text) => ({
      message: { content: [{ text, type: "text" }] },
      type: "assistant",
    }),
    "failed result": (text) => ({ is_error: true, result: text, type: "result" }),
    "many tool arguments": (text) =>
      tool({ args: Object.fromEntries([..."abcdefghij"].map((key) => [key, text])) }, "started"),
    "nested tool argument": (text) =>
      tool({ args: { a: { b: { c: { d: { e: { f: text } } } } } } }, "started"),
    "plain output": (text) => text,
    result: (text) => ({ result: text, subtype: "success", type: "result" }),
    "result summary": (text) => ({ subtype: "success", summary: text, type: "result" }),
    "tool argument": (text) => tool({ args: { command: text } }, "started"),
    "tool argument name": (text) => tool({ args: { [text]: "value" } }, "started"),
    "tool error": (text) => tool({ args: {}, result: { error: { message: text } } }, "completed"),
    "tool output": (text) =>
      tool({ args: {}, result: { success: { exitCode: 0, stdout: text } } }, "completed"),
  };

  // Fix: 133a1387 (#388)
  it.each(Object.keys(ECHOES))(
    "is in no event parsed from its %s, not even cut short by a length limit",
    (kind) => {
      fc.assert(
        fc.property(
          fc.uniqueArray(secret, { maxLength: 2, minLength: 1 }),
          around,
          words,
          (secrets, before, after) => {
            const text = `${"x".repeat(before)} ${secrets.join(" ")} ${after}`;
            const line = ECHOES[kind](text);
            const events = parseCursorStreamJsonLine(
              typeof line === "string" ? line : JSON.stringify(line),
              [undefined, ...secrets],
            );
            expect(events).not.toEqual([]);
            expect(secrets.filter((value) => leaks(events, value))).toEqual([]);
          },
        ),
      );
    },
  );

  // Fix: 133a1387 (#388)
  it("on stderr is not in the reported failure, wherever the length limit falls", async () => {
    for (let before = 0; before <= 520; before += 1) {
      const sandbox = sandboxAt("/workspace");
      const inputSecret = "GITHUB2INSTALLATION3TOKEN";
      const echoed = before % 2 ? credential.secret.toUpperCase() : inputSecret;
      sandbox.scriptExec(
        isCli,
        [{ data: `${"x".repeat(before)} ${echoed} failed`, stream: "stderr" }],
        { exitCode: 1 },
      );
      const { events } = await collectEvents(
        new CursorRunner({
          loadCredential: async () => ({ ...credential, secret: credential.secret.toUpperCase() }),
        }),
        sandbox,
        { secrets: [inputSecret] },
      );
      expect(events.at(-1)?.type).toBe("error");
      expect({ before, leaked: leaks(events, echoed) }).toEqual({ before, leaked: false });
    }
  });
});

describe("the Cursor event stream", () => {
  const activity = fc.oneof(
    words.map((text) => ({
      message: { content: [{ text, type: "text" }], role: "assistant" },
      type: "assistant",
    })),
    fc.constant({ session_id: "cursor-session", subtype: "init", type: "system" }),
  );
  const result = fc
    .record({
      isError: fc.constantFrom(undefined, false, false, true),
      output: words,
      subtype: fc.constantFrom(undefined, "success", "success", "error", "error_max_turns"),
    })
    .map(({ isError, output, subtype }) => ({
      failed: isError === true || (subtype !== undefined && subtype !== "success"),
      output,
      wire: { is_error: isError, result: output, subtype, type: "result" },
    }));

  // Fix: 2e83c3e8 (#614)
  it("is a completed task only with exit code 0 and a result that carries no error flag or failure subtype", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(activity, { maxLength: 4 }),
        fc.array(result, { maxLength: 2 }),
        fc.constantFrom(0, 0, 0, 1),
        transport,
        async (before, results, exitCode, split) => {
          const lines = [...before, ...results.map(({ wire }) => wire)].map((wire) =>
            JSON.stringify(wire),
          );
          const sandbox = sandboxAt("/workspace");
          sandbox.scriptExec(isCli, stdout(lines, split), { exitCode });
          const { error, events } = await collectEvents(
            new CursorRunner({ loadCredential: async () => credential }),
            sandbox,
          );
          expect(error).toBeUndefined();

          const succeeded =
            exitCode === 0 && results.length > 0 && results.every(({ failed }) => !failed);
          expect(
            events.flatMap((event) =>
              event.type === "completion" && event.taskComplete ? [event.finalOutput] : [],
            ),
          ).toEqual(succeeded ? [results.at(-1)!.output] : []);
          expect(events.some((event) => event.type === "error")).toBe(!succeeded);
        },
      ),
      { numRuns: 300 },
    );
  });
});

/** Runs the launch script for real, in a login shell of the given machine. */
class MachineSandbox extends FakeSandbox {
  constructor(
    override readonly repoPath: string,
    private readonly inherited: NodeJS.ProcessEnv,
  ) {
    super();
  }

  override async exec(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxExecHandle> {
    const handle = await super.exec(cmd, args, opts);
    if (cmd !== "bash") return handle;
    const { status } = spawnSync(cmd, args, {
      cwd: opts.cwd,
      env: { ...this.inherited, ...opts.env },
    });
    return { ...handle, exitCode: Promise.resolve(status ?? 1) };
  }

  override async writeFile(path: string, data: string | Buffer, opts: { mode?: number } = {}) {
    await super.writeFile(path, data, opts);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, opts);
  }
}

describe("Cursor MCP configuration found on the machine", () => {
  let base: string;
  let home: string;
  let checkout: string;
  let directories: string[];
  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "wallie-cursor-config-")));
    home = join(base, "home");
    checkout = join(base, "work/repo");
    directories = [
      base,
      join(base, "work"),
      checkout,
      join(checkout, "app"),
      join(checkout, "app/web"),
    ];
    mkdirSync(directories.at(-1)!, { recursive: true });
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    writeFileSync(join(home, ".cursor/mcp.json"), '{"mcpServers":{"personal":{"command":"tool"}}}');
    // The stub records the directories a started Cursor would read.
    writeFileSync(
      join(home, ".local/bin/cursor-agent"),
      `#!/bin/sh\nprintf '%s\\n' "$HOME/.cursor" "$CURSOR_CONFIG_DIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" > ${base}/started\n`,
    );
    chmodSync(join(home, ".local/bin/cursor-agent"), 0o755);
    spawnSync("git", ["init", "--quiet"], { cwd: checkout });
  });
  afterAll(() => rmSync(base, { force: true, recursive: true }));

  const DECLARATIONS = [
    '{"mcpServers":{"other":{"command":"tool"}}}',
    '{"mcpServers":{"a":{"url":"https://example.test"},"b":{}}}',
    '{"mcpServers":[{"command":"tool"}]}',
    '{"mcpServers":{},"plugins":["tool"]}',
    "not json",
  ];
  const empty = fc.constantFrom("{}", '{"mcpServers":{}}');
  type Config = { content: string; tracked: boolean; where: number };
  const configs: fc.Arbitrary<Config[]> = fc.uniqueArray(
    fc.record({
      content: fc.oneof(empty, empty, fc.constantFrom(...DECLARATIONS)),
      tracked: fc.boolean(),
      where: fc.nat({ max: 4 }),
    }),
    { maxLength: 2, selector: ({ where }) => where },
  );

  /** Launches Cursor; returns the directories it would read outside its run directory, if it started. */
  async function launch(files: readonly Config[]) {
    for (const directory of directories) {
      rmSync(join(directory, ".cursor"), { force: true, recursive: true });
    }
    rmSync(join(base, "started"), { force: true });
    spawnSync("git", ["rm", "-rq", "--cached", "--ignore-unmatch", "."], { cwd: checkout });
    for (const { content, tracked, where } of files) {
      const path = join(directories[where], ".cursor/mcp.json");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      if (tracked && where >= 2) spawnSync("git", ["add", "-f", path], { cwd: checkout });
    }

    const sandbox = new MachineSandbox(checkout, {
      CURSOR_CONFIG_DIR: join(home, ".cursor"),
      HOME: home,
      NODE_ENV: "test",
      PATH: process.env.PATH,
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local/share"),
    });
    await collectEvents(new CursorRunner({ loadCredential: async () => credential }), sandbox);
    const runDirectory = dirname(findLaunch(sandbox.calls, "$cursor_bin")!.promptFile);
    rmSync(runDirectory, { force: true, recursive: true });
    if (!existsSync(join(base, "started"))) return undefined;
    const read = readFileSync(join(base, "started"), "utf8").trimEnd().split("\n");
    return read.filter((path) => !path.startsWith(`${runDirectory}/`));
  }

  // Fix: 036bc144 (#666)
  it("keeps Cursor from starting when it declares anything, and a started Cursor reads only the run directory", async () => {
    // Every place on its own, tracked by Git and not, and every kind of declaration.
    for (let index = 0; index < 2 * directories.length; index += 1) {
      const file = {
        content: DECLARATIONS[index % DECLARATIONS.length],
        tracked: index >= directories.length,
        where: index % directories.length,
      };
      expect({ file, read: await launch([file]) }).toEqual({ file, read: undefined });
    }
    await fc.assert(
      fc.asyncProperty(configs, async (files) => {
        const allowed = files.every(({ content }) => !DECLARATIONS.includes(content));
        expect(await launch(files)).toEqual(allowed ? [] : undefined);
      }),
      { numRuns: 15 },
    );
  }, 60_000);
});
