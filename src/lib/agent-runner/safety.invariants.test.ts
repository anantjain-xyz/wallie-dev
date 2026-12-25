import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { ChatGptCodexCredential, CodexCredential } from "@/lib/codex/contracts";
import { FakeSandbox, type FakeExecCall } from "@/lib/sandbox/fake";

import { ClaudeCodeRunner } from "./claude-code";
import { CodexRunner } from "./codex";
import { CursorRunner } from "./cursor";
import { OpenCodeRunner } from "./opencode";
import { PiRunner } from "./pi";
import { withRunnerCredentials } from "./scoped-credentials";
import { isOpenCodeCatalogRefresh } from "./test-helpers";
import type { AgentEvent, AgentRunner } from "./types";

const key = "synthetic-provider-credential";
const providers = ["claude-code", "codex", "cursor", "opencode", "pi"] as const;
type Provider = (typeof providers)[number];

const chatGptAuth: ChatGptCodexCredential = {
  type: "chatgpt_auth_json",
  secret: JSON.stringify({ tokens: { access_token: key } }),
  userId: "user",
  expiresAt: null,
  authCacheLastRefresh: null,
  credentialGeneration: "generation",
  credentialVersion: 1,
  reconnectReason: null,
  reconnectRequired: false,
};
const codexCredentials: CodexCredential[] = [
  { type: "platform_api_key", expiresAt: null, secret: key },
  { type: "codex_access_token", expiresAt: null, secret: key },
  chatGptAuth,
];

function runnerFor(provider: Provider, codexCredential = codexCredentials[0]!): AgentRunner {
  switch (provider) {
    case "codex":
      return new CodexRunner({
        loadCredential: async () => codexCredential,
        chatGptAuthStore: {
          loadChatGptAuth: async () => chatGptAuth,
          markChatGptAuthReconnectRequired: async () => undefined,
          persistChatGptAuthJson: async () => true,
        },
      });
    case "claude-code":
      return new ClaudeCodeRunner({ loadCredential: async () => ({ secret: key }) });
    case "cursor":
      return new CursorRunner({ loadCredential: async () => ({ scope: "factory", secret: key }) });
    case "opencode":
      return new OpenCodeRunner({
        loadAuth: async () => ({ credential: { secret: key } }),
        model: "opencode/model",
      });
    case "pi":
      return new PiRunner({ loadCredential: async () => ({ secret: key }) });
  }
}

async function collect(source: AsyncIterable<AgentEvent>) {
  const events: AgentEvent[] = [];
  try {
    for await (const event of source) events.push(event);
    return { events };
  } catch (error) {
    return { events, error };
  }
}

const isAgentLaunch = (call: FakeExecCall) =>
  call.cmd === "bash" &&
  !call.args.some((arg) => arg.startsWith("mkdir -p ") && !arg.includes("codex ")) &&
  !isOpenCodeCatalogRefresh(call);

class CheckoutSandbox extends FakeSandbox {
  constructor(override readonly repoPath: string) {
    super();
  }
}

/** Paths of the directories a command creates, whether run directly or through a shell. */
function createdDirectories({ cmd, args }: FakeExecCall): string[] {
  if (cmd === "mkdir") return [args.at(-1) ?? ""];
  return args.flatMap((arg) =>
    [...arg.matchAll(/mkdir -p '([^']+)'/g)].map(([, path]) => path ?? ""),
  );
}

describe("runner files", () => {
  const segment = fc
    .string({ unit: fc.constantFrom(..."abcdefgh-_. "), minLength: 1, maxLength: 8 })
    .map((value) => `d${value}d`);
  const checkout = fc
    .tuple(
      fc.constantFrom("/vercel/", "/home/user/", "/workspace/", "/tmp/", "/tmp/wallie-"),
      fc.array(segment, { minLength: 1, maxLength: 3 }),
    )
    .map(([root, segments]) => root + segments.join("/"));

  // Fix: 64bb3455 (#554)
  it("are all created outside the checkout and readable only by the owner, for every runner", async () => {
    await fc.assert(
      fc.asyncProperty(
        checkout,
        fc.constantFrom(...codexCredentials),
        fc.boolean(),
        fc.string(),
        async (repoPath, codexCredential, scoped, prompt) => {
          for (const provider of providers) {
            const sandbox = new CheckoutSandbox(repoPath);
            // A scoped factory run accepts only a platform API key for Codex.
            const credential = scoped ? codexCredentials[0] : codexCredential;
            const { error } = await collect(
              runnerFor(provider, credential).start({
                sandbox,
                prompt,
                sessionId: "session",
                ...(scoped ? { scopedCredential: true } : {}),
              }),
            );
            expect(error).toBeUndefined();
            expect(sandbox.calls.some(isAgentLaunch)).toBe(true);

            expect(sandbox.files.size).toBeGreaterThan(0);
            const paths = [...sandbox.files.keys(), ...sandbox.calls.flatMap(createdDirectories)];
            expect(
              paths.filter((path) => path === repoPath || path.startsWith(`${repoPath}/`)),
              provider,
            ).toEqual([]);
            for (const { mode } of sandbox.files.values()) expect(mode).toBe(0o600);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

// No "E", so no window of a generated value can appear in the "[REDACTED]" marker.
const valueUnit = fc.constantFrom(..."ABCDFGHJKLMNPQRSTUVWXYZ0123456789");
const valueText = fc.string({ unit: valueUnit, minLength: 24, maxLength: 48 });

describe("runner excerpts", () => {
  const shapes: ReadonlyArray<(value: string) => string> = [
    (value) => `ghp_${value}`,
    (value) => `github_pat_${value}`,
    (value) => `sk-${value}`,
    (value) => `sb_${value}`,
    (value) => `vca_${value}`,
    (value) => `xoxb-${value}`,
    (value) => `eyJ${value}.${value}.${value}`,
    (value) => `Bearer ${value}`,
    (value) => `DB_PASSWORD=${value}`,
    (value) => `{"client_secret": "${value}"}`,
    (value) => `postgres://user:${value}@db.example.test/app`,
  ];
  // Excerpts are cut at 500 characters, so most values are placed across that cut.
  const offset = fc.oneof(
    { weight: 5, arbitrary: fc.integer({ min: 455, max: 500 }) },
    { weight: 1, arbitrary: fc.nat(700) },
  );

  // The name alone marks these values as secret: the value has no telling shape.
  const secretField = fc.record({
    name: fc.constantFrom("api_key", "password", "clientSecret", "GITHUB_TOKEN", "authorization"),
    first: fc.boolean(),
  });

  function toolCall(provider: Provider, input: Record<string, string>): unknown {
    switch (provider) {
      case "opencode":
        return {
          type: "tool_use",
          part: { callID: "call", tool: "bash", state: { status: "completed", input, output: "" } },
        };
      case "cursor":
        return {
          type: "tool_call",
          subtype: "started",
          call_id: "call",
          tool_call: { shellToolCall: { args: input } },
        };
      case "codex":
        return { type: "tool_call", call_id: "call", name: "bash", arguments: input };
      case "pi":
        return { type: "tool_execution_start", toolCallId: "call", toolName: "bash", args: input };
      case "claude-code":
        // Claude forwards whole, uncut input; run-events.ts redacts it before storing.
        return { type: "ping" };
    }
  }

  // Fix: eabaf3e5 (#639)
  it("never contain part of an unregistered credential, wherever the excerpt is cut", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...shapes),
        valueText,
        offset,
        fc.nat(9),
        fc.option(secretField),
        async (shape, value, position, fields, named) => {
          const text = `${"log ".repeat(200).slice(0, position)}\n${shape(value)}\nend`;
          const secretInput = named ? { [named.name]: value } : {};
          const input = {
            ...(named?.first ? secretInput : {}),
            ...Object.fromEntries(
              Array.from({ length: fields }, (_, index) => [`f${index}`, "word ".repeat(96)]),
            ),
            command: text,
            ...(named?.first ? {} : secretInput),
          };
          for (const provider of providers) {
            const sandbox = new FakeSandbox();
            sandbox.scriptExec(
              isAgentLaunch,
              [
                { stream: "stdout", data: `${JSON.stringify(toolCall(provider, input))}\n` },
                { stream: "stderr", data: text },
              ],
              { exitCode: 1 },
            );
            const { events, error } = await collect(
              runnerFor(provider).start({ sandbox, prompt: "p", sessionId: "s" }),
            );
            expect(error).toBeUndefined();
            expect(events.filter((event) => event.type === "error")).toHaveLength(1);
            expect(events.filter((event) => event.type === "tool_use")).toHaveLength(
              provider === "claude-code" ? 0 : 1,
            );
            const recorded = JSON.stringify(events);
            for (let start = 0; start + 6 <= value.length; start += 1)
              expect(recorded, provider).not.toContain(value.slice(start, start + 6));
          }
        },
      ),
      { numRuns: 60, endOnFailure: true },
    );
  });
});

describe("runner events", () => {
  const plain = fc.string({ unit: fc.constantFrom(..."abc xyz.\n"), maxLength: 12 });
  // The second secret starts with the first one, or with a letter of its own.
  const secretPair = fc
    .tuple(valueText, valueText, fc.constantFrom("", "/", '"', " +"), fc.boolean(), fc.boolean())
    .map(([first, second, special, envelope, extended]) => {
      const shorter = `Q${first}${special}${first}`;
      const values = [shorter, `${extended ? shorter : ""}Z${second}`] as const;
      return {
        values,
        registered: envelope
          ? [JSON.stringify({ tokens: { access_token: values[0] } }), values[1]]
          : [...values],
      };
    });
  const spelling = fc.constantFrom<(value: string) => string>(
    (value) => value,
    encodeURIComponent,
    (value) => JSON.stringify(value).slice(1, -1),
  );
  const piece = fc.oneof(
    plain.map((text) => ({ text })),
    fc.record({ secret: fc.constantFrom(0 as const, 1 as const), spell: spelling }),
  );
  type Piece = { text: string } | { secret: 0 | 1; spell: (value: string) => string };
  const message = fc.array(piece, { minLength: 1, maxLength: 5 });
  const stream = fc.record({
    pieces: message,
    cuts: fc.array(fc.nat(10_000), { maxLength: 12 }),
  });
  const other = fc.record({
    type: fc.constantFrom("tool_use", "tool_result", "error", "completion"),
    pieces: message,
  });

  const write = (pieces: Piece[], values: readonly [string, string]) =>
    pieces.map((part) => ("text" in part ? part.text : part.spell(values[part.secret]))).join("");
  const redacted = (pieces: Piece[]) =>
    pieces.map((part) => ("text" in part ? part.text : "[REDACTED]")).join("");
  const split = (text: string, cuts: number[]) => {
    const at = [0, ...cuts.map((cut) => cut % (text.length + 1)).sort((a, b) => a - b)];
    return at.map((start, index) => text.slice(start, at[index + 1]));
  };
  function toEvent(type: string, text: string): AgentEvent {
    switch (type) {
      case "tool_use":
        return { type, tool: "bash", input: text };
      case "tool_result":
        return { type, tool: "bash", output: text, status: "success" };
      case "error":
        return { type, message: text };
      case "completion":
        return { type, taskComplete: true, summary: text, finalOutput: text };
      default:
        return { type: type === "text" ? "text" : "progress", text };
    }
  }
  const joined = (events: AgentEvent[], type: "text" | "progress") =>
    events.flatMap((event) => (event.type === type ? [event.text] : [])).join("");

  // Fix: 64bb3455 (#554)
  it("hide every secret however the text is split and interleaved, and keep all other text", async () => {
    await fc.assert(
      fc.asyncProperty(
        secretPair,
        fc.record({ text: stream, progress: stream }),
        fc.array(other, { maxLength: 4 }),
        fc.infiniteStream(fc.nat(2)),
        fc.boolean(),
        fc.option(message),
        async ({ values, registered }, channels, others, order, late, thrown) => {
          const queues: AgentEvent[][] = [
            split(write(channels.text.pieces, values), channels.text.cuts).map((text) =>
              toEvent("text", text),
            ),
            split(write(channels.progress.pieces, values), channels.progress.cuts).map((text) =>
              toEvent("progress", text),
            ),
            others.map(({ type, pieces }) => toEvent(type, write(pieces, values))),
          ];
          const sent: AgentEvent[] = [];
          while (queues.some((queue) => queue.length)) {
            const available = queues.filter((queue) => queue.length);
            sent.push(available[order.next().value % available.length]!.shift()!);
          }

          const { events, error } = await collect(
            withRunnerCredentials(
              { prompt: "p", sessionId: "s", ...(late ? {} : { secrets: registered }) },
              async function* (safety) {
                if (late) for (const secret of registered) safety.addSecret(secret);
                yield* sent;
                if (thrown) throw new Error(write(thrown, values));
              },
            ),
          );

          if (thrown) {
            expect((error as Error).message).toBe(redacted(thrown));
            // The stream stops early, but nothing unredacted may have left before that.
            for (const type of ["text", "progress"] as const)
              expect(redacted(channels[type].pieces).startsWith(joined(events, type))).toBe(true);
            return;
          }
          expect(error).toBeUndefined();
          expect(events.map(({ type }) => type)).toEqual(sent.map(({ type }) => type));
          expect(joined(events, "text")).toBe(redacted(channels.text.pieces));
          expect(joined(events, "progress")).toBe(redacted(channels.progress.pieces));
          expect(
            events.filter((event) => event.type !== "text" && event.type !== "progress"),
          ).toEqual(others.map(({ type, pieces }) => toEvent(type, redacted(pieces))));
        },
      ),
      { numRuns: 300 },
    );
  });

  it("hold a secret back while it can still be the start of a longer one", async () => {
    await fc.assert(
      fc.asyncProperty(
        valueText,
        valueText,
        plain,
        fc.constantFrom("text" as const, "progress" as const),
        fc.boolean(),
        async (shorter, rest, before, type, longer) => {
          const sent = [before + shorter, longer ? rest : " done"];
          const { events } = await collect(
            withRunnerCredentials(
              { prompt: "p", sessionId: "s", secrets: [shorter, shorter + rest] },
              async function* () {
                for (const text of sent) yield { type, text };
              },
            ),
          );
          expect(events).toEqual([
            { type, text: `${before}[REDACTED]` },
            { type, text: longer ? "" : " done" },
          ]);
        },
      ),
    );
  });
});
