import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileFunction } from "node:vm";

import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AttemptHandoffError,
  VALIDATION_COMMAND_TAIL_MS,
  VALIDATION_IO_MS,
} from "@/lib/pipeline/attempt-handoff";
import { renderRunEnvironmentFile } from "@/lib/pipeline/run-environment";
import { shellQuote } from "@/lib/sandbox/command";
import type { SandboxExecHandle, SandboxHandle } from "@/lib/sandbox/types";

import {
  captureValidationEvidence,
  MAX_EVIDENCE_LOG_BYTES,
  redactValidationCommand,
  redactValidationOutput,
  redactValidationText,
} from "./capture";
import { validationPlanSchema, type ValidationPlan } from "./contracts";

type Sandbox = Pick<SandboxHandle, "exec" | "repoPath" | "writeFile">;
type Exec = SandboxHandle["exec"];

const commitSha = "a".repeat(40);
const cleanCheckout = JSON.stringify({ clean: true, commitSha, treeSha: "b".repeat(40) });
const timings = async () => undefined;

function handle(result: Promise<{ code: number; stdout: string }>, kill = () => undefined) {
  return {
    exitCode: result.then(({ code }) => code),
    kill: async () => kill(),
    logs: async function* () {},
    output: () => result.then(({ stdout }) => ({ stderr: "", stdout })),
  } satisfies SandboxExecHandle;
}

const written: string[] = [];
afterEach(() => {
  for (const path of written.splice(0)) fs.rmSync(path, { force: true });
});

/** The checkout never changes; only the supervisor of a validation command reaches `run`. */
function sandboxWith(run: Exec): Sandbox {
  return {
    exec: async (file, args, options) =>
      args.length === 2
        ? handle(Promise.resolve({ code: 0, stdout: cleanCheckout }))
        : run(file, args, options),
    repoPath: tmpdir(),
    writeFile: async (path, data) => {
      written.push(path);
      fs.writeFileSync(path, data);
    },
  };
}

/** A validation command that prints `text` and writes it to its report, both read back whole. */
const outputSandbox = (text: string): Sandbox =>
  sandboxWith(async () => {
    const bytes = Buffer.from(text).toString("base64");
    const stdout = JSON.stringify({
      exitCode: 0,
      log: bytes,
      reports: [{ bytes, key: "result" }],
      truncated: false,
    });
    return handle(Promise.resolve({ code: 0, stdout }));
  });

const planOf = (commands: unknown[]): ValidationPlan =>
  validationPlanSchema.parse({ commands, version: 1 });

/** What the simulated shell does with a command. Any other text exits 0 at once. */
type Program = {
  exitCode?: number;
  output?: Array<{ bytes: number; stream: "stderr" | "stdout" }>;
  report?: boolean;
  runMs?: number;
};
const NEVER = Infinity;
type SimulatedRun = { endedAt: number | null; startedAt: number };

/** Runs the real supervisor script on the fake clock; only its child process is simulated. */
class SimulatedShell {
  readonly launches: Array<{ requestedAt: number; startedAt: number }> = [];
  readonly runs: SimulatedRun[] = [];

  constructor(private readonly launchDelays: readonly number[] = []) {}

  readonly sandbox = sandboxWith(async (_, [, script, ...args]) => {
    const launch = { requestedAt: Date.now(), startedAt: NaN };
    const delay = this.launchDelays[this.launches.push(launch) - 1] ?? 0;
    if (delay === NEVER) return new Promise<never>(() => undefined);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    launch.startedAt = Date.now();
    return handle(this.supervise(script, args));
  });

  private supervise(script: string, args: string[]) {
    return new Promise<{ code: number; stdout: string }>((resolve) => {
      let stdout = "";
      const exit = new Error("process.exit");
      const load = createRequire(import.meta.url);
      let killChild = () => {};
      const modules: Record<string, unknown> = {
        "node:child_process": {
          spawn: (_: string, shell: string[], options: { env: Record<string, string> }) => {
            const child = this.start(shell.at(-1) ?? "", options.env.WALLIE_EVIDENCE_DIR);
            killChild = child.stop;
            return child.process;
          },
        },
        "node:fs": { ...fs, writeSync: (_: number, text: string) => void (stdout += text) },
      };
      try {
        compileFunction(script, ["require", "process"])(
          (name: string) => modules[name] ?? load(name),
          {
            argv: ["node", ...args],
            env: {},
            exit: (code: number) => {
              resolve({ code, stdout });
              throw exit;
            },
            kill: () => killChild(),
            once: () => undefined,
            stdout: {
              write: (text: string) => {
                stdout += text;
                resolve({ code: 0, stdout });
              },
            },
          },
        );
      } catch (error) {
        if (error !== exit) throw error;
      }
    });
  }

  private start(command: string, evidenceDirectory: string) {
    const program = (command.startsWith("{") ? JSON.parse(command) : {}) as Program;
    const run: SimulatedRun = { endedAt: null, startedAt: Date.now() };
    this.runs.push(run);
    const stream = () => Object.assign(new EventEmitter(), { destroy: () => undefined });
    const child = Object.assign(new EventEmitter(), {
      pid: 1,
      stderr: stream(),
      stdout: stream(),
      unref: () => undefined,
    });
    const stop = () => {
      run.endedAt ??= Date.now();
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      for (const { bytes, stream: name } of program.output ?? [])
        child[name].emit("data", Buffer.alloc(bytes, "x"));
      if (program.report) fs.writeFileSync(join(evidenceDirectory, "report.txt"), "retained");
      stop();
      child.emit("close", program.exitCode ?? 0);
    }, program.runMs ?? 0);
    return { process: child, stop };
  }
}

/** Advances the fake clock in steps, as real provider calls would, until the work settles. */
async function onFakeClock<T>(work: () => Promise<T>) {
  vi.useFakeTimers({
    now: Date.parse("2026-12-01T00:00:00Z"),
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  try {
    let settled: { at: number; error?: unknown; value?: T } | undefined;
    work().then(
      (value) => (settled = { at: Date.now(), value }),
      (error: unknown) => (settled = { at: Date.now(), error }),
    );
    for (;;) {
      await new Promise((resolve) => setImmediate(resolve));
      if (settled) return settled;
      vi.advanceTimersByTime(500);
    }
  } finally {
    vi.useRealTimers();
  }
}

afterEach(() => vi.useRealTimers());

const identifier = fc.stringMatching(/^[A-Z][A-Z0-9_]{0,8}$/);
const literal = fc.stringMatching(/^[a-z0-9]{16,24}$/);
const credentialName = fc
  .tuple(
    fc.constantFrom("", "NPM_", "my_"),
    fc.constantFrom("TOKEN", "SECRET", "password", "API_KEY", "apikey", "CREDENTIAL"),
    fc.constantFrom("", "_2"),
  )
  .map((parts) => parts.join(""));
const reference = fc
  .tuple(fc.oneof(identifier, credentialName), fc.constantFrom("$A", "${A}", "${A:-}", "${A:?}"))
  .map(([name, form]) => form.replace("A", name));
const header = (value: string, quote: string, bearer: string) =>
  `curl -H ${quote}Authorization: ${bearer}${value}${quote} https://example.test`;
const quoted = fc.constantFrom('"', "'");
/** Commands that hold a credential in a form other than a whole shell word or bearer header. */
const credentialForm = fc.constantFrom<(name: string, value: string, quote: string) => string>(
  (name, value, quote) => `curl -H ${quote}X-${name}: ${value}${quote} https://example.test`,
  (name, value, quote) => `curl --header=${quote}${name}:${value}${quote} https://example.test`,
  (_, value, quote) => header(value, quote, "token "),
  (_, value, quote) => header(value, quote, "Basic "),
  (name, value) => `curl https://example.test/?${name}=${value}`,
  (name, value, quote) => `curl ${quote}https://example.test/?${name}=${value}${quote}`,
  (name, value, quote) => `curl ${quote}https://example.test/?${name}=${value}&page=2${quote}`,
  (name, value, quote) => `npm config set ${quote}//registry.test/:_${name}=${value}${quote}`,
  (name, value) => `curl -d '{"${name}":"${value}","page":2}' https://example.test`,
  (name, value) => `curl -d '{"page":2,"${name}": "'"${value}"'"}' https://example.test`,
  (name, value) => `bash -c "curl -H 'X-${name}: ${value}' https://example.test"`,
  (name, value) => `bash -c 'curl -H "X-${name}: ${value}" https://example.test'`,
  (name, value) => `bash -c "curl -H \\"X-${name}: ${value}\\" https://example.test"`,
  (name, value) => `cat <<EOF > config.yaml\n${name}: ${value}\nEOF`,
);
const harmlessPart = fc.constantFrom("pnpm test", "node check.js --ci", 'echo "done"', "FOO=bar");
const referencePart = fc.oneof(
  fc
    .tuple(credentialName, reference, fc.constantFrom("", '"', "'"))
    .map(([name, value, quote]) => `${name}=${quote}${value}${quote}`),
  fc
    .tuple(reference, quoted, fc.constantFrom("", "Bearer "))
    .map(([value, quote, bearer]) => header(value, quote, bearer)),
  fc
    .tuple(credentialForm, credentialName, reference, quoted)
    .map(([form, name, value, quote]) => form(name, value, quote)),
);
const separator = fc.constantFrom(" ", " && ", "; ", " | ", "\n");
const referenceParts = fc
  .array(fc.oneof(harmlessPart, referencePart), { maxLength: 5 })
  .chain((parts) => referencePart.map((part) => [...parts, part]));
const joined = (parts: string[], separators: string[]) =>
  parts.map((part, index) => (index ? separators[index - 1] : "") + part).join("");
const separators = fc.array(separator, { maxLength: 7, minLength: 7 });
const referenceCommand = fc
  .tuple(referenceParts, separators)
  .map(([parts, between]) => joined(parts, between));

describe("redaction of validation output", () => {
  /** The patterns as they were before they took linear time. Feed them short text only. */
  const originalRedaction = (text: string) =>
    text
      .replace(
        /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
        "[REDACTED]",
      )
      .replace(
        /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{16,})\b/g,
        "[REDACTED]",
      )
      .replace(
        /(\b(?:authorization\s*:\s*(?:bearer\s+)?|[\w-]*(?:token|secret|password|api[_-]?key|credential)[\w-]*["']?\s*[:=]\s*))["']?[^\r\n,;]+/gi,
        "$1[REDACTED]",
      );

  // Everything the patterns react to: key words, their neighbours, separators and value ends.
  const fragments = [
    ..."abAZ09_-:=\"',; \t\n\r.\u00e9$",
    ...["token", "SECRET", "password", "api_key", "api-key", "ApiKey", "credential"],
    ...["token-", "-token", "_token_", "token:", 'token":', "token =", "a-", "--", "\n\n"],
    ...["authorization", "Authorization:", "authorization : bearer ", "bearer"],
    ...["ghp_", "github_pat_", "sk-", "sk-0123456789abcdef"],
    ...["-----", "BEGIN ", "END ", "PRIVATE KEY"],
    ...["-----BEGIN PRIVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----"],
    ...["-----BEGIN PUBLIC KEY-----", "-----END RSA PRIVATE KEY-----", "-----END PUBLIC KEY-----"],
  ];
  const fragment = fc.constantFrom(...fragments);

  it("removes exactly what the original patterns removed", () => {
    fc.assert(
      fc.property(fc.array(fragment, { maxLength: 24 }), (parts) => {
        const text = parts.join("");
        expect(redactValidationText(text)).toBe(originalRedaction(text));
      }),
      { numRuns: 20_000 },
    );
  }, 60_000);

  /** Credentials that Wallie was never told about, in the shapes tools print them. */
  const unknownCredential = fc.constantFrom<(value: string) => string>(
    (value) => `deploy --token ${value}`,
    (value) => `mysql -u root -p${value} app`,
    (value) => `postgres://app:${value}@db.test/app`,
    (value) => `GET /callback?code=${value}&page=2`,
    (value) => `curl -H "Authorization: Basic ${value}" https://example.test`,
    (value) => `{"Authorization":"Basic ${value}","page":2}`,
    (value) => `{"Authorization":"Bearer ${value}","page":2}`,
    (value) => `body: {\\"password\\":\\"${value}\\"}`,
    (value) => JSON.stringify({ password: `a,${value}` }),
    (value) => `sent Bearer ${value}`,
    (value) => `session eyJ${value}.${value}.${value}`,
    (value) => `slack xoxb-${value}-${value}`,
    (value) => `key sb_${value}`,
  );
  const line = fc.oneof(
    { weight: 3, arbitrary: fc.array(fragment, { maxLength: 6 }).map((parts) => parts.join("")) },
    { weight: 1, arbitrary: fc.constantFrom("PASS src/a.test.ts", '{"tests": 3}', "it's done") },
  );

  it("removes an unknown credential in every shape from a log and a report, whatever is printed around it", async () => {
    await fc.assert(
      fc.asyncProperty(
        unknownCredential,
        literal,
        fc.array(line, { maxLength: 3 }),
        fc.array(line, { maxLength: 3 }),
        async (shape, value, before, after) => {
          const output = [...before, shape(value), ...after].join("\n");
          const plan = planOf([
            {
              command: "pnpm test",
              key: "test",
              reports: [{ key: "result", kind: "report", path: "result.txt", required: true }],
              timeoutSeconds: 5,
            },
          ]);
          const result = await captureValidationEvidence({
            commitSha,
            plan,
            sandbox: outputSandbox(output),
          });
          const stored = result.assets.map(({ bytes }) => Buffer.from(bytes).toString());
          expect(stored).toHaveLength(2);
          for (const text of stored) expect(text).not.toContain(value);
        },
      ),
      { numRuns: 400 },
    );
  });

  // CPU time, not wall time, so that other processes on the machine do not count. A linear
  // pass needs milliseconds at the longest length. Each length doubles the one before, so a
  // superlinear pattern goes over the budget at a length it can still finish.
  const CPU_BUDGET_MS = 1_000;
  const LONGEST = 256 * 1024;

  function expectLinear(prefix: string, unit: string, suffix: string) {
    for (let length = 1024; length <= LONGEST; length *= 2) {
      const text = prefix + unit.repeat(Math.ceil(length / unit.length)) + suffix;
      const before = process.cpuUsage();
      // It ends with `redactValidationText`.
      redactValidationOutput(text, []);
      const { system, user } = process.cpuUsage(before);
      const overBudget = (system + user) / 1_000 > CPU_BUDGET_MS;
      expect({ length, overBudget, unit }).toEqual({ length, overBudget: false, unit });
    }
  }

  it("takes linear time however any fragment is repeated", () => {
    // The finite alphabet first, one by one, then generated combinations of it.
    for (const unit of fragments) expectLinear("", unit, "");
    fc.assert(
      fc.property(
        fc.option(fragment, { nil: "" }),
        fc.array(fragment, { maxLength: 4, minLength: 2 }).map((parts) => parts.join("")),
        fc.option(fragment, { nil: "" }),
        expectLinear,
      ),
      { endOnFailure: true, numRuns: 60 },
    );
  }, 60_000);
});

describe("credentials in a validation command", () => {
  // Fix: 3ea0c14b (#627)
  it("keeps a command whose credential assignments and Authorization headers each hold one environment reference, and removes a literal credential in every recognized form", () => {
    const literalPart = fc
      .tuple(literal, credentialName, reference, quoted, fc.nat({ max: 6 }), fc.boolean())
      .map(([value, name, variable, quote, shape, isKnown]) => ({
        // Only the value itself tells that a bare word is a secret; every other form must do so alone.
        secrets: isKnown || shape === 6 ? [value] : [],
        text: [
          `${name}=${value}`,
          `${name}=${quote}${value}${quote}`,
          `${name}="${variable}"${value}`,
          `${name}=\${OTHER:-${value}}`,
          header(value, quote, "Bearer "),
          `echo ghp_${value}`,
          `deploy ${value}`,
        ][shape]!,
        value,
      }));
    fc.assert(
      fc.property(
        referenceParts,
        separators,
        literalPart,
        fc.nat(),
        (parts, between, secret, at) => {
          const references = joined(parts, between);
          expect(redactValidationCommand(references, secret.secrets)).toBe(references);

          const mixed = parts.toSpliced(at % (parts.length + 1), 0, secret.text);
          expect(redactValidationCommand(joined(mixed, between), secret.secrets)).not.toContain(
            secret.value,
          );
        },
      ),
      { numRuns: 500 },
    );
  });

  it("removes a literal credential in every other form, alone or beside a reference", () => {
    const nearReference = fc.constantFrom<(value: string, variable: string) => string>(
      (value) => value,
      (value, variable) => `${variable}-${value}`,
      (value, variable) => `${value}${variable}`,
      (value) => `\${OTHER:-${value}}`,
      (value) => `$(echo ${value})`,
    );
    fc.assert(
      fc.property(
        referenceParts,
        separators,
        fc.tuple(credentialForm, credentialName, literal, reference, quoted, nearReference),
        fc.nat(),
        (parts, between, [form, name, value, variable, quote, near], at) => {
          const secret = form(name, near(value, variable), quote);
          const mixed = parts.toSpliced(at % (parts.length + 1), 0, secret);
          expect(redactValidationCommand(joined(mixed, between))).not.toContain(value);
        },
      ),
      { numRuns: 1_000 },
    );
  });

  it("treats a command without a reference like any other text", () => {
    const part = fc.constantFrom(
      ...[
        "token",
        "a",
        "-",
        "_",
        ":",
        "=",
        " ",
        '"',
        "'",
        "\\",
        ",",
        ";",
        "&",
        "`",
        "$(",
        ")",
        "\n",
      ],
      ...["Authorization: ", "bearer ", '"password":', "{", "}", "."],
    );
    fc.assert(
      fc.property(fc.array(part, { maxLength: 16 }), (parts) => {
        const text = parts.join("");
        expect(redactValidationCommand(text)).toBe(redactValidationText(text));
      }),
      { numRuns: 20_000 },
    );
  });

  it.each([
    'curl -H "X-Api-Key: $API_KEY literal-credential" https://example.test',
    `curl -H "X-Api-Key: $API_KEY"'literal-credential' https://example.test`,
    `curl -H 'Accept: a' "X-Api-Key: "$API_KEY' literal-credential'`,
    'curl -H "Authorization: Digest literal-credential"',
    'curl -u "$API_TOKEN:literal-credential" https://example.test',
    "PASSWORD=literal-credential-token=$TOKEN pnpm test",
    "TOKEN=$(printf literal-credential) pnpm test",
    "TOKEN=${TOKEN:?literal-credential} pnpm test",
    'TOKEN="$(printf "literal-credential")" pnpm test',
  ])("does not take a reference near it for the whole value: %s", (text) => {
    expect(redactValidationCommand(text)).not.toContain("literal-credential");
  });

  it.each([
    'curl -u "$API_TOKEN:" https://example.test',
    'test -n "${API_TOKEN:-}" && pnpm test',
    'curl -u "$API_TOKEN:$API_SECRET" https://example.test',
  ])("keeps a reference whose own name is a credential name: %s", (text) => {
    expect(redactValidationCommand(text)).toBe(text);
  });

  // Fix: 3ea0c14b (#627)
  it("records such a planned command with only environment references exactly as planned", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(referenceCommand, { maxLength: 3, minLength: 1 }),
        async (texts) => {
          const plan = planOf(
            texts.map((command, index) => ({ command, key: `check-${index}`, timeoutSeconds: 5 })),
          );
          const { value } = await onFakeClock(() =>
            captureValidationEvidence({ commitSha, plan, sandbox: new SimulatedShell().sandbox }),
          );
          expect(value?.records.map(({ command }) => command)).toEqual(texts);
        },
      ),
    );
  });
});

describe("the verdict on a validation command", () => {
  // Fix: 0a1dd24e (#1060)
  it("depends on its exit code and required report, never on how much it printed", async () => {
    const program = fc.record({
      exitCode: fc.oneof(
        { arbitrary: fc.constant(0), weight: 2 },
        fc.integer({ max: 255, min: 1 }),
      ),
      output: fc.array(
        fc.record({
          bytes: fc.oneof(
            fc.nat({ max: 300 }),
            fc.integer({ max: MAX_EVIDENCE_LOG_BYTES + 2, min: MAX_EVIDENCE_LOG_BYTES - 2 }),
            fc.constant(4 * MAX_EVIDENCE_LOG_BYTES),
          ),
          stream: fc.constantFrom("stdout" as const, "stderr" as const),
        }),
        { maxLength: 4 },
      ),
      report: fc.boolean(),
      requiresReport: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(program, { maxLength: 4, minLength: 1 }),
        fc.boolean(),
        async (programs, inAttempt) => {
          const { sandbox } = new SimulatedShell();
          const plan = planOf(
            programs.map(({ requiresReport, ...behavior }, index) => ({
              command: JSON.stringify(behavior),
              key: `check-${index}`,
              reports: [
                { key: "report", kind: "report", path: "report.txt", required: requiresReport },
              ],
              timeoutSeconds: 60,
            })),
          );
          const { value } = await onFakeClock(() =>
            captureValidationEvidence({
              commitSha,
              plan,
              sandbox,
              ...(inAttempt ? { handoff: { deadlineMs: Date.now() + 600_000, timings } } : {}),
            }),
          );
          expect(value?.records.map(({ exitCode, status }) => ({ exitCode, status }))).toEqual(
            programs.map(({ exitCode, report, requiresReport }) => ({
              exitCode,
              status: exitCode === 0 && (report || !requiresReport) ? "passed" : "failed",
            })),
          );
          // A cut log could hold part of a secret, so an oversized one is not kept at all.
          const logBytes = new Map(value?.assets.map((asset) => [asset.key, asset.bytes.length]));
          for (const [index, { output }] of programs.entries()) {
            const printed = output.reduce((total, { bytes }) => total + bytes, 0);
            expect(logBytes.get(`check-${index}/log`)).toBe(
              printed <= MAX_EVIDENCE_LOG_BYTES ? printed : undefined,
            );
          }
        },
      ),
    );
  });
});

describe("the time a validation command gets", () => {
  // Durations end in 5 ms and every limit in 0 ms, so a command never ends exactly at a limit.
  const runMs = (max: number) => fc.nat({ max: max / 10 }).map((value) => value * 10 + 5);

  // Fix: 54a0e99c (#1062)
  it("names the command that reached its own timeout, at any position in the plan", async () => {
    const finishing = fc.integer({ max: 30, min: 1 }).chain((timeoutSeconds) =>
      fc.record({
        runMs: runMs(timeoutSeconds * 1000 - 10),
        timeoutSeconds: fc.constant(timeoutSeconds),
      }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(finishing, { maxLength: 5 }),
        fc.integer({ max: 30, min: 1 }),
        fc.array(finishing, { maxLength: 3 }),
        async (before, timeoutSeconds, after) => {
          const slow = { runMs: timeoutSeconds * 1000 + 5, timeoutSeconds };
          const shell = new SimulatedShell();
          const { error } = await onFakeClock(() =>
            captureValidationEvidence({
              commitSha,
              handoff: { deadlineMs: Date.now() + 600_000, timings },
              plan: planOf(
                [...before, slow, ...after].map((command, index) => ({
                  command: JSON.stringify({ runMs: command.runMs }),
                  key: `check-${index}`,
                  timeoutSeconds: command.timeoutSeconds,
                })),
              ),
              sandbox: shell.sandbox,
            }),
          );
          expect(error).toBeInstanceOf(AttemptHandoffError);
          expect(error).toMatchObject({
            code: "validation_timeout",
            diagnostic: {
              failure: "command_timeout",
              path: `commands.${before.length}.timeoutSeconds`,
              stage: "commands",
            },
          });
          expect(shell.runs).toHaveLength(before.length + 1);
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: 0826c783 (#1033)
  it("is the smaller of its declared timeout and the time left in the window, and only running out ends the attempt", async () => {
    const command = fc.record({
      launchDelayMs: fc.oneof(
        { arbitrary: fc.constant(0), weight: 5 },
        { arbitrary: fc.nat({ max: 800 }).map((value) => value * 10), weight: 3 },
        { arbitrary: fc.constant(NEVER), weight: 1 },
      ),
      runMs: fc.oneof({ arbitrary: runMs(4_000), weight: 2 }, runMs(60_000)),
      timeoutSeconds: fc.oneof(fc.integer({ max: 60, min: 1 }), fc.constant(86_400)),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(command, { maxLength: 4, minLength: 1 }),
        fc.oneof(fc.nat({ max: 300 }), fc.nat({ max: 6_000 })).map((value) => value * 10),
        async (commands, runwayMs) => {
          const shell = new SimulatedShell(commands.map(({ launchDelayMs }) => launchDelayMs));
          let cutoff = 0;
          const { at, error, value } = await onFakeClock(() => {
            // The harness probes that follow a command need the tail of the window.
            cutoff = Date.now() + runwayMs;
            return captureValidationEvidence({
              commitSha,
              handoff: { deadlineMs: cutoff + VALIDATION_COMMAND_TAIL_MS, timings },
              plan: planOf(
                commands.map((entry, index) => ({
                  command: JSON.stringify({ runMs: entry.runMs }),
                  key: `check-${index}`,
                  timeoutSeconds: entry.timeoutSeconds,
                })),
              ),
              sandbox: shell.sandbox,
            });
          });

          let started = 0;
          let expected: string | undefined;
          for (const [index, entry] of commands.entries()) {
            const launch = shell.launches[index];
            if (!launch) {
              // Refused only because no declarable timeout fits any more.
              expect(cutoff - at).toBeLessThan(1_000);
              expected = "insufficient_runway";
              break;
            }
            const { requestedAt, startedAt } = launch;
            expect(cutoff - requestedAt).toBeGreaterThanOrEqual(1_000);
            if (entry.launchDelayMs === NEVER) {
              // A provider that never answers gets one I/O allowance on top of the command's time.
              const bound = Math.min(entry.timeoutSeconds * 1000, cutoff - requestedAt);
              expect(at - requestedAt - bound - VALIDATION_IO_MS).toBeLessThan(1_000);
              expected = "validation_timeout";
              break;
            }
            if (startedAt >= cutoff) {
              expected = "insufficient_runway";
              break;
            }
            const limit = Math.min(entry.timeoutSeconds * 1000, cutoff - startedAt);
            expect(shell.runs[started]).toEqual({
              endedAt: startedAt + Math.min(entry.runMs, limit),
              startedAt,
            });
            started += 1;
            if (entry.runMs > limit) {
              expected =
                limit === entry.timeoutSeconds * 1000
                  ? "validation_timeout"
                  : "insufficient_runway";
              break;
            }
          }
          expect(shell.runs).toHaveLength(started);
          expect((error as AttemptHandoffError | undefined)?.code).toBe(expected);
          if (!expected)
            expect(value?.records.map(({ status }) => status)).toEqual(
              commands.map(() => "passed"),
            );
        },
      ),
      { numRuns: 500 },
    );
  });
});

/** Runs the supervisor as a real process, like a provider that can only stop that one process. */
function processSandbox(
  env: Partial<NodeJS.ProcessEnv>,
  hooks: { beforeStart?: () => Promise<void>; started?: (process: ChildProcess) => void } = {},
) {
  return sandboxWith(async (file, args, options) => {
    await hooks.beforeStart?.();
    const child = spawn(file, args, { env: { ...env, ...options?.env } as NodeJS.ProcessEnv });
    hooks.started?.(child);
    options?.signal?.addEventListener("abort", () => child.kill("SIGKILL"));
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    const result = new Promise<{ code: number; stdout: string }>((resolve) =>
      child.once("close", (code) => resolve({ code: code ?? 1, stdout })),
    );
    return handle(result, () => void child.kill("SIGKILL"));
  });
}

describe("the processes of a validation command", { timeout: 60_000 }, () => {
  const directories: string[] = [];
  const scratchFile = (name: string) => {
    const directory = fs.mkdtempSync(join(tmpdir(), "wallie-capture-invariants-"));
    directories.push(directory);
    return join(directory, name);
  };
  afterEach(() => {
    for (const directory of directories.splice(0))
      fs.rmSync(directory, { force: true, recursive: true });
  });

  // Fix: 0a1dd24e (#1060)
  it("see the sandbox's own variables, the workspace secrets and the evidence directory, and nothing else from the harness", async () => {
    const value = fc.stringMatching(/^[ -~]{0,12}$/);
    const variables = (prefix: string) =>
      fc.dictionary(
        fc.stringMatching(/^[A-Z0-9_]{1,6}$/).map((name) => prefix + name),
        value,
        { maxKeys: 4 },
      );
    const shellVariables = new Set(["OLDPWD", "PWD", "SHLVL", "_"]);
    await fc.assert(
      fc.asyncProperty(
        variables("SANDBOX_"),
        fc.option(variables("SECRET_")),
        fc.boolean(),
        fc.boolean(),
        async (own, secrets, setsGitVariable, inAttempt) => {
          const base = {
            ...own,
            PATH: process.env.PATH ?? "",
            ...(setsGitVariable ? { GIT_NO_REPLACE_OBJECTS: "sandbox value" } : {}),
          };
          const seen = scratchFile("env");
          let runEnvironmentPath: string | undefined;
          if (secrets) {
            runEnvironmentPath = scratchFile("secrets");
            const entries = Object.entries(secrets);
            fs.writeFileSync(
              runEnvironmentPath,
              renderRunEnvironmentFile({
                entries,
                names: entries.map(([name]) => name),
                reserved: [],
                values: [],
              }),
            );
          }
          await captureValidationEvidence({
            commitSha,
            plan: planOf([
              { command: `env -0 > ${shellQuote(seen)}`, key: "env", timeoutSeconds: 30 },
            ]),
            runEnvironmentPath,
            sandbox: processSandbox(base),
            ...(inAttempt ? { handoff: { deadlineMs: Date.now() + 600_000, timings } } : {}),
          });
          const environment = Object.fromEntries(
            fs
              .readFileSync(seen, "utf8")
              .split("\0")
              .filter(Boolean)
              .map((entry) => [
                entry.slice(0, entry.indexOf("=")),
                entry.slice(entry.indexOf("=") + 1),
              ])
              .filter(([name]) => !shellVariables.has(name)),
          );
          expect(environment).toEqual({
            ...secrets,
            ...base,
            WALLIE_EVIDENCE_DIR: expect.any(String) as string,
          });
        },
      ),
      { numRuns: 12 },
    );
  });

  type Tree = { children: Tree[]; ends: boolean; ignoresTerm: boolean };
  const tree = (depth: number): fc.Arbitrary<Tree> =>
    fc.record({
      children: depth ? fc.array(tree(depth - 1), { maxLength: 2 }) : fc.constant([]),
      ends: fc.boolean(),
      ignoresTerm: fc.boolean(),
    });
  const size = (node: Tree): number =>
    1 + node.children.reduce((total, child) => total + size(child), 0);
  /** Every process writes its id. A parent may end before the children it started. */
  const script = (node: Tree, pids: string): string =>
    [
      `echo $BASHPID >> ${shellQuote(pids)}`,
      ...(node.ignoresTerm ? ["trap '' TERM"] : []),
      ...node.children.map((child) => `( ${script(child, pids)} ) &`),
      node.ends && node.children.length ? "exit 0" : "exec sleep 60",
    ].join("\n");

  // Fix: bb1dc9ec (#930)
  it("all end, if they stayed in its process group, when the command is canceled, times out or reaches the end of the window", async () => {
    const groups = new Set<number>();
    const readPids = (path: string) =>
      fs.existsSync(path) ? fs.readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
    /** Live processes of the groups; a killed process may stay as a zombie until it is reaped. */
    const survivors = () =>
      spawnSync("ps", ["-e", "-o", "pgid=", "-o", "stat="], { encoding: "utf8" })
        .stdout.split("\n")
        .map((line) => line.trim().split(/\s+/))
        .filter(([group, state]) => groups.has(Number(group)) && !state.startsWith("Z")).length;

    async function endedBy(
      cause: "canceled" | "canceled during launch" | "own timeout" | "window",
      node: Tree,
    ) {
      const pids = scratchFile("pids");
      const phase = new AbortController();
      const canceled = new AttemptHandoffError("validation_timeout");
      let launch: () => void = () => undefined;
      let closed: Promise<unknown> = Promise.resolve();
      const launching = new Promise<void>((resolve) => (launch = resolve));
      const sandbox = processSandbox(process.env, {
        beforeStart: async () => {
          if (cause !== "canceled during launch") return;
          phase.abort(canceled);
          await new Promise((resolve) => setImmediate(resolve));
        },
        started: (child) => {
          closed = new Promise((resolve) => child.once("close", resolve));
          launch();
        },
      });
      const outcome = captureValidationEvidence({
        commitSha,
        handoff: {
          deadlineMs:
            Date.now() + VALIDATION_COMMAND_TAIL_MS + (cause === "window" ? 1_300 : 600_000),
          timings,
        },
        plan: planOf([
          {
            command: script(node, pids),
            key: randomUUID(),
            timeoutSeconds: cause === "own timeout" ? 1 : 300,
          },
        ]),
        sandbox,
        signal: phase.signal,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      if (cause === "canceled") {
        await vi.waitFor(() => expect(readPids(pids)).toHaveLength(size(node)), {
          interval: 10,
          timeout: 20_000,
        });
        phase.abort(canceled);
      }
      const error = await outcome;
      // The attempt ends before this launch does; every other launch came first, if there was one.
      if (cause === "canceled during launch") await launching;
      await closed;
      const [leader] = readPids(pids);
      if (leader) groups.add(Number(leader));
      return error;
    }

    try {
      await fc.assert(
        fc.asyncProperty(tree(2), tree(1), tree(2), tree(2), async (...trees) => {
          const errors = await Promise.all([
            endedBy("canceled", trees[0]),
            endedBy("canceled during launch", trees[1]),
            endedBy("own timeout", trees[2]),
            endedBy("window", trees[3]),
          ]);
          await vi.waitFor(() => expect(survivors()).toBe(0), { interval: 20, timeout: 3_000 });
          expect(errors.map((error) => (error as AttemptHandoffError | undefined)?.code)).toEqual([
            "validation_timeout",
            "validation_timeout",
            "validation_timeout",
            "insufficient_runway",
          ]);
        }),
        { endOnFailure: true, numRuns: 2 },
      );
    } finally {
      for (const group of groups) spawnSync("kill", ["-KILL", "--", `-${group}`]);
    }
  });
});
