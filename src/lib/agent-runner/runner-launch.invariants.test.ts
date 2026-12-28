import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { AGENT_PROVIDERS, type AgentProvider } from "@/lib/agent-config/contracts";
import { CODEX_CREDENTIAL_TYPES, type CodexCredentialType } from "@/lib/codex/contracts";

import { createAgentRunner, type CreateAgentRunnerOptions } from "./index";
import {
  codexCredential,
  codexCredentialOptions,
  collectEvents,
  findLaunch,
  sandboxAt,
} from "./runner-launch.fixtures";

const PROGRAMS: Record<AgentProvider, string> = {
  "claude-code": "claude",
  codex: "codex",
  cursor: "$cursor_bin",
  opencode: "opencode",
  pi: "pi",
};

type Launch = {
  codexType?: CodexCredentialType;
  late: boolean;
  model: string;
  repoPath: string;
};

async function launch(
  provider: AgentProvider,
  { codexType = "platform_api_key", late, model, repoPath }: Launch,
) {
  const credential = { secret: "agent-credential" };
  const own = late ? { loadCredential: async () => credential } : { credential };
  const cursor = {
    ...credential,
    expiresAt: "2027-01-01T00:00:00.000Z",
    generation: "generation-1",
    userId: "user-1",
  };
  const options: Record<AgentProvider, CreateAgentRunnerOptions> = {
    "claude-code": { claudeCode: { ...own, model } },
    codex: { codex: { ...codexCredentialOptions(codexCredential(codexType), late), model } },
    cursor: {
      cursor: {
        ...(late ? { loadCredential: async () => cursor } : { credential: cursor }),
        model,
      },
    },
    opencode: {
      openCode: {
        ...(late ? { loadAuth: async () => ({ credential }) } : { credential }),
        model,
      },
    },
    pi: { pi: { ...own, model } },
  };
  const sandbox = sandboxAt(repoPath);
  await collectEvents(createAgentRunner(provider, options[provider]), sandbox);
  const started = findLaunch(sandbox.calls, PROGRAMS[provider]);
  if (!started) throw new Error(`${provider} was not launched.`);
  return { ...started, sandbox };
}

const modelCharacters = [..."abcdefghijklmnopqrstuvwxyz0123456789", ..."[]'\"$ .:-_`\\"];
const modelName = fc
  .tuple(
    fc.constantFrom("claude-opus-5-5", "gpt-6.3", "m"),
    fc.oneof(
      fc.constantFrom("", "[1m]"),
      fc.string({ maxLength: 12, unit: fc.constantFrom(...modelCharacters) }),
    ),
  )
  .map((parts) => `${parts.join("")}x`);
const repoPath = fc.oneof(
  fc.constantFrom("/home/user/wallie/repo", "/workspace", "/vercel/sandbox", "/srv/it's here"),
  fc
    .array(fc.stringMatching(/^[a-z][a-z0-9 _.-]{0,8}$/), { maxLength: 4, minLength: 1 })
    .map((parts) => `/mnt/${parts.join("/")}`),
);
type Target = Pick<Launch, "codexType"> & { name: string; provider: AgentProvider };
const TARGETS = AGENT_PROVIDERS.flatMap((provider): Target[] =>
  provider === "codex"
    ? CODEX_CREDENTIAL_TYPES.map((codexType) => ({
        codexType,
        name: `codex with ${codexType}`,
        provider,
      }))
    : [{ codexType: undefined, name: provider, provider }],
).map((target) => [target.name, target] as const);

describe("the launch of an agent CLI", () => {
  // Fix: bcd766c8 (#107)
  it.each(AGENT_PROVIDERS)("passes %s exactly the configured model", async (provider) => {
    await fc.assert(
      fc.asyncProperty(modelName, fc.boolean(), async (name, late) => {
        // These two accept only provider/model ids and refuse anything else before launch.
        const model =
          provider === "opencode" || provider === "pi"
            ? `opencode/${name.replace(/[^a-z0-9.-]/g, "")}`
            : name;
        const { argv } = await launch(provider, { late, model, repoPath: "/workspace" });
        expect(
          argv.flatMap((word, index) => (word === "--model" ? [argv[index + 1]] : [])),
        ).toEqual([model]);
      }),
    );
  });

  // Fix: 04a0d1c4 (#126)
  it.each(TARGETS)(
    "keeps %s inside the sandbox's own checkout and run directory, wherever the checkout is",
    async (_, { codexType, provider }) => {
      await fc.assert(
        fc.asyncProperty(repoPath, fc.boolean(), async (path, late) => {
          const { argv, call, promptFile, sandbox } = await launch(provider, {
            codexType,
            late,
            model: "opencode/model",
            repoPath: path,
          });
          const runDirectory = sandbox.calls.find(({ cmd }) => cmd === "mkdir")!.args.at(-1)!;
          const isInside = (file: string) =>
            [path, runDirectory].some((root) => file === root || file.startsWith(`${root}/`));

          expect(call.opts.cwd).toBe(path);
          expect(sandbox.files.get(promptFile)?.data.toString()).toBe("task");
          const used = [...argv, ...Object.values(call.opts.env ?? {}), ...sandbox.files.keys()];
          expect(used.filter((value) => value.startsWith("/") && !isInside(value))).toEqual([]);
        }),
      );
    },
  );
});
