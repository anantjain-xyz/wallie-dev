import fc from "fast-check";

import type { ChatGptCodexCredential, CodexCredential } from "@/lib/codex/contracts";
import type { FactoryMcpManifest } from "@/lib/factory-mcp/manifest";
import { FakeSandbox, type FakeExecCall } from "@/lib/sandbox/fake";
import type { SandboxLogEntry } from "@/lib/sandbox/types";

import type { AgentEvent, AgentRunner, AgentRunnerStartInput } from "./types";

/** Splits a script into commands and words, for the quoting the runners use. */
export function shellCommands(script: string): string[][] {
  const commands: string[][] = [[]];
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) commands.at(-1)!.push(word);
    word = undefined;
  };
  for (let index = 0; index < script.length; index += 1) {
    const character = script[index];
    if (character === "'" || character === '"') {
      const end = script.indexOf(character, index + 1);
      if (end < 0) throw new Error("Unterminated quote.");
      word = (word ?? "") + script.slice(index + 1, end);
      index = end;
    } else if (/[\n;&|]/.test(character)) {
      endWord();
      if (commands.at(-1)!.length) commands.push([]);
    } else if (/[<>]/.test(character)) {
      endWord();
      commands.at(-1)!.push(character);
    } else if (/\s/.test(character)) {
      endWord();
    } else {
      word = (word ?? "") + character;
    }
  }
  endWord();
  return commands.filter((command) => command.length > 0);
}

interface CliLaunch {
  argv: string[];
  call: FakeExecCall;
  /** The file redirected to standard input. */
  promptFile: string;
}

/** The agent CLI's own argument list, whichever shell or launcher starts it. */
export function findLaunch(calls: readonly FakeExecCall[], program: string): CliLaunch | undefined {
  for (const call of calls) {
    if (call.cmd === "env") {
      const [promptFile, , , ...argv] = call.args.slice(call.args.indexOf("--") + 1);
      return { argv, call, promptFile };
    }
    if (call.cmd !== "bash" && call.cmd !== "sh") continue;
    for (const words of shellCommands(call.args.at(-1)!)) {
      const start = words.findIndex((word) => !/^(exec|env|-i|\w+=[^]*)$/.test(word));
      const input = words.indexOf("<");
      if (words[start] === program && input > start) {
        return { argv: words.slice(start + 1, input), call, promptFile: words[input + 1] };
      }
    }
  }
  return undefined;
}

export function sandboxAt(repoPath: string): FakeSandbox {
  return Object.assign(new FakeSandbox(), { repoPath });
}

export async function collectEvents(
  runner: AgentRunner,
  sandbox: FakeSandbox,
  input: Partial<AgentRunnerStartInput> = {},
): Promise<{ error?: unknown; events: AgentEvent[] }> {
  const events: AgentEvent[] = [];
  try {
    for await (const event of runner.start({
      prompt: "task",
      sandbox,
      sessionId: "session",
      ...input,
    })) {
      events.push(event);
    }
    return { events };
  } catch (error) {
    return { error, events };
  }
}

export type Transport = { cuts: number[]; finalNewline: boolean };
/** Every way a provider may split a stream into chunks, with or without a last newline. */
export const transport: fc.Arbitrary<Transport> = fc.record({
  cuts: fc.array(fc.nat({ max: 10_000 }), { maxLength: 6 }),
  finalNewline: fc.boolean(),
});

export function stdout(
  lines: readonly string[],
  { cuts, finalNewline }: Transport,
): SandboxLogEntry[] {
  const text = lines.join("\n") + (finalNewline ? "\n" : "");
  const points = [0, ...cuts.map((cut) => cut % (text.length + 1)), text.length].sort(
    (left, right) => left - right,
  );
  return points
    .slice(1)
    .map((end, index) => ({ data: text.slice(points[index], end), stream: "stdout" as const }));
}

export const CODEX_CREDENTIAL_TYPES = [
  "platform_api_key",
  "codex_access_token",
  "chatgpt_auth_json",
] as const;

export function codexCredential(
  type: (typeof CODEX_CREDENTIAL_TYPES)[number],
  secret = "codex-credential",
): CodexCredential {
  if (type !== "chatgpt_auth_json") return { expiresAt: null, secret, type };
  return {
    authCacheLastRefresh: null,
    credentialGeneration: "generation-1",
    credentialVersion: 1,
    expiresAt: null,
    reconnectReason: null,
    reconnectRequired: false,
    secret,
    type,
    userId: "user-1",
  } satisfies ChatGptCodexCredential;
}

/** Codex options for a credential known up front or loaded late. */
export function codexCredentialOptions(credential: CodexCredential, late: boolean) {
  return {
    chatGptAuthStore: {
      loadChatGptAuth: async () => credential as ChatGptCodexCredential,
      markChatGptAuthReconnectRequired: async () => undefined,
      persistChatGptAuthJson: async () => true,
    },
    ...(late ? { loadCredential: async () => credential } : { credential }),
  };
}

const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;

/** Input of a factory run with `count` approved MCP servers. */
export function approvedMcp(
  count: number,
): Pick<AgentRunnerStartInput, "mcp" | "scopedCredential"> {
  const manifest: FactoryMcpManifest = {
    agentId: uuid(1),
    servers: Array.from({ length: count }, (_, index) => ({
      auth: { kind: "bearer", secretBindingId: uuid(300 + index) },
      endpoint: `https://server-${index}.example.test/mcp`,
      operations: ["read_item"],
      revisionNumber: 1,
      serverId: uuid(200 + index),
      serverSlug: `server-${index}`,
      toolRevisionId: uuid(100 + index),
    })),
  };
  return {
    mcp: {
      loadCredentials: async () =>
        new Map(
          manifest.servers.map(({ toolRevisionId }, index) => [
            toolRevisionId,
            `mcp-bearer-fixture-${index}`,
          ]),
        ),
      manifest,
    },
    scopedCredential: true,
  };
}
