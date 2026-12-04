import { describe, expect, it } from "vitest";

import { BENCHMARK_INFERENCE_PROVIDERS } from "@/lib/factory-benchmarks/inference-providers";
import { FakeSandbox } from "@/lib/sandbox/fake";

import { CodexRunner, codexExecArgs } from "./codex";
import { OpenCodeRunner } from "./opencode";
import { harnessPath } from "./test-helpers";
import type { AgentRunner } from "./types";

// Exact-bytes pins for the isolated benchmark replay configuration. A change
// here alters what the sandboxed CLI sends to the inference provider.

const modelId = "gpt-4.1-2025-04-14";

async function drain(runner: AgentRunner, sandbox: FakeSandbox) {
  for await (const _ of runner.start({ sandbox, sessionId: "replay", prompt: "Change it" })) {
    void _;
  }
}

function launchArgs(sandbox: FakeSandbox) {
  const args = sandbox.calls.find(({ cmd }) => cmd === "env")?.args ?? [];
  // The launcher program is shared and pinned by its own module.
  return args.map((arg, index) =>
    args[index - 1] === "-e"
      ? "<launcher>"
      : arg.replace(/\/tmp\/wallie-(?:codex|opencode)-[0-9a-f-]{36}/g, "<private>"),
  );
}

describe("isolated benchmark replay configuration", () => {
  it("writes the exact OpenCode replay config and auth files", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("env", []);
    await drain(
      new OpenCodeRunner({
        isolatedBenchmark: true,
        executablePath: "/opt/opencode",
        model: `openai/${modelId}`,
      }),
      sandbox,
    );

    const config = sandbox.files.get(harnessPath(sandbox, "config/opencode/opencode.json"));
    const auth = sandbox.files.get(harnessPath(sandbox, "data/opencode/auth.json"));
    expect(config?.mode).toBe(0o600);
    expect(auth?.mode).toBe(0o600);
    expect(config?.data.toString("utf8")).toBe(
      '{"mcp":{},"enabled_providers":["openai"],"model":"openai/gpt-4.1-2025-04-14","small_model":"openai/gpt-4.1-2025-04-14","share":"disabled","provider":{"openai":{"npm":"@ai-sdk/openai","options":{"baseURL":"https://api.openai.com/v1"},"whitelist":["gpt-4.1-2025-04-14"],"models":{"gpt-4.1-2025-04-14":{"name":"gpt-4.1-2025-04-14"}}}},"permission":{"webfetch":"deny","websearch":"deny","external_directory":"deny"}}',
    );
    expect(auth?.data.toString("utf8")).toBe(
      '{"openai":{"type":"api","key":"wallie-benchmark-sandbox-placeholder"}}\n',
    );
    expect(launchArgs(sandbox)).toMatchInlineSnapshot(`
      [
        "CI=1",
        "XDG_CONFIG_HOME=<private>/config",
        "XDG_DATA_HOME=<private>/data",
        "XDG_STATE_HOME=<private>/state",
        "XDG_CACHE_HOME=<private>/cache",
        "OPENCODE_CONFIG=<private>/config/opencode/opencode.json",
        "OPENCODE_CONFIG_DIR=<private>/config/opencode",
        "OPENCODE_CONFIG_CONTENT={}",
        "OPENCODE_DISABLE_CLAUDE_CODE=1",
        "OPENCODE_DISABLE_PROJECT_CONFIG=1",
        "GIT_AUTHOR_EMAIL=287554934+wallie-dev[bot]@users.noreply.github.com",
        "GIT_AUTHOR_NAME=wallie-dev[bot]",
        "GIT_COMMITTER_EMAIL=287554934+wallie-dev[bot]@users.noreply.github.com",
        "GIT_COMMITTER_NAME=wallie-dev[bot]",
        "HOME=<private>",
        "TMPDIR=<private>",
        "OPENCODE_DISABLE_AUTOUPDATE=1",
        "OPENCODE_PURE=1",
        "OPENCODE_DISABLE_MODELS_FETCH=1",
        "node",
        "-e",
        "<launcher>",
        "--",
        "<private>/prompt.txt",
        "/opt/opencode",
        "["CI","XDG_CONFIG_HOME","XDG_DATA_HOME","XDG_STATE_HOME","XDG_CACHE_HOME","OPENCODE_CONFIG","OPENCODE_CONFIG_DIR","OPENCODE_CONFIG_CONTENT","OPENCODE_DISABLE_CLAUDE_CODE","OPENCODE_DISABLE_PROJECT_CONFIG","GIT_AUTHOR_EMAIL","GIT_AUTHOR_NAME","GIT_COMMITTER_EMAIL","GIT_COMMITTER_NAME","HOME","TMPDIR","OPENCODE_DISABLE_AUTOUPDATE","OPENCODE_PURE","OPENCODE_DISABLE_MODELS_FETCH"]",
        "run",
        "--format",
        "json",
        "--model",
        "openai/gpt-4.1-2025-04-14",
      ]
    `);
  });

  it("rejects an OpenCode replay model of an unregistered provider", () => {
    expect(
      () =>
        new OpenCodeRunner({
          isolatedBenchmark: true,
          executablePath: "/opt/opencode",
          model: `opencode/${modelId}`,
        }),
    ).toThrow(
      new Error("Isolated OpenCode replay requires a registered benchmark inference provider."),
    );
  });

  it("writes the exact OpenCode replay config for an OpenRouter model", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("env", []);
    await drain(
      new OpenCodeRunner({
        isolatedBenchmark: true,
        executablePath: "/opt/opencode",
        model: "openrouter/google/gemini-3.5-flash",
      }),
      sandbox,
    );

    const config = sandbox.files.get(harnessPath(sandbox, "config/opencode/opencode.json"));
    const auth = sandbox.files.get(harnessPath(sandbox, "data/opencode/auth.json"));
    expect(config?.data.toString("utf8")).toBe(
      '{"mcp":{},"enabled_providers":["openrouter"],"model":"openrouter/google/gemini-3.5-flash","small_model":"openrouter/google/gemini-3.5-flash","share":"disabled","provider":{"openrouter":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://openrouter.ai/api/v1"},"whitelist":["google/gemini-3.5-flash"],"models":{"google/gemini-3.5-flash":{"name":"google/gemini-3.5-flash"}}}},"permission":{"webfetch":"deny","websearch":"deny","external_directory":"deny"}}',
    );
    expect(auth?.data.toString("utf8")).toBe(
      '{"openrouter":{"type":"api","key":"wallie-benchmark-sandbox-placeholder"}}\n',
    );
    expect(launchArgs(sandbox).slice(-5)).toEqual([
      "run",
      "--format",
      "json",
      "--model",
      "openrouter/google/gemini-3.5-flash",
    ]);
  });

  it("refuses a Codex replay against OpenRouter and names the harness to use", () => {
    expect(
      () =>
        new CodexRunner({
          isolatedBenchmark: true,
          executablePath: "/opt/codex",
          model: "google/gemini-3.5-flash",
          inferenceProviderId: "openrouter",
        }),
    ).toThrow(new Error("OpenRouter benchmark replay runs only with OpenCode."));
  });

  it("builds the exact Codex replay arguments", () => {
    expect(
      codexExecArgs(
        modelId,
        "/vercel/sandbox",
        "high",
        "/tmp/final.md",
        undefined,
        BENCHMARK_INFERENCE_PROVIDERS.openai,
      ),
    ).toMatchInlineSnapshot(`
      [
        "exec",
        "--model",
        "gpt-4.1-2025-04-14",
        "--sandbox",
        "danger-full-access",
        "-c",
        "model_reasoning_effort="high"",
        "-c",
        "cli_auth_credentials_store="file"",
        "-c",
        "mcp_servers={}",
        "-c",
        "features.apps=false",
        "-c",
        "features.plugins=false",
        "-c",
        "features.skill_mcp_dependency_install=false",
        "-c",
        "features.web_search_request=false",
        "-c",
        "features.web_search_cached=false",
        "-c",
        "model_provider="wallie_benchmark"",
        "-c",
        "model_providers.wallie_benchmark.name="Wallie OpenAI replay"",
        "-c",
        "model_providers.wallie_benchmark.base_url="https://api.openai.com/v1"",
        "-c",
        "model_providers.wallie_benchmark.env_key="OPENAI_API_KEY"",
        "-c",
        "model_providers.wallie_benchmark.wire_api="responses"",
        "-c",
        "model_providers.wallie_benchmark.supports_websockets=false",
        "-c",
        "web_search="disabled"",
        "--dangerously-bypass-approvals-and-sandbox",
        "--cd",
        "/vercel/sandbox",
        "--json",
        "--output-last-message",
        "/tmp/final.md",
        "-",
      ]
    `);
  });

  it("launches Codex replay with the exact environment and arguments", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("env", []);
    await drain(
      new CodexRunner({
        isolatedBenchmark: true,
        executablePath: "/opt/codex",
        model: modelId,
        inferenceProviderId: "openai",
        effort: "high",
      }),
      sandbox,
    ).catch(() => undefined);
    expect(launchArgs(sandbox)).toMatchInlineSnapshot(`
      [
        "CI=1",
        "CODEX_HOME=<private>/codex",
        "GIT_AUTHOR_EMAIL=287554934+wallie-dev[bot]@users.noreply.github.com",
        "GIT_AUTHOR_NAME=wallie-dev[bot]",
        "GIT_COMMITTER_EMAIL=287554934+wallie-dev[bot]@users.noreply.github.com",
        "GIT_COMMITTER_NAME=wallie-dev[bot]",
        "OPENAI_API_KEY=wallie-benchmark-sandbox-placeholder",
        "HOME=<private>",
        "node",
        "-e",
        "<launcher>",
        "--",
        "<private>/prompt.txt",
        "/opt/codex",
        "["CI","CODEX_HOME","GIT_AUTHOR_EMAIL","GIT_AUTHOR_NAME","GIT_COMMITTER_EMAIL","GIT_COMMITTER_NAME","OPENAI_API_KEY","HOME"]",
        "exec",
        "--model",
        "gpt-4.1-2025-04-14",
        "--sandbox",
        "danger-full-access",
        "-c",
        "model_reasoning_effort="high"",
        "-c",
        "cli_auth_credentials_store="file"",
        "-c",
        "mcp_servers={}",
        "-c",
        "features.apps=false",
        "-c",
        "features.plugins=false",
        "-c",
        "features.skill_mcp_dependency_install=false",
        "-c",
        "features.web_search_request=false",
        "-c",
        "features.web_search_cached=false",
        "-c",
        "model_provider="wallie_benchmark"",
        "-c",
        "model_providers.wallie_benchmark.name="Wallie OpenAI replay"",
        "-c",
        "model_providers.wallie_benchmark.base_url="https://api.openai.com/v1"",
        "-c",
        "model_providers.wallie_benchmark.env_key="OPENAI_API_KEY"",
        "-c",
        "model_providers.wallie_benchmark.wire_api="responses"",
        "-c",
        "model_providers.wallie_benchmark.supports_websockets=false",
        "-c",
        "web_search="disabled"",
        "--dangerously-bypass-approvals-and-sandbox",
        "--cd",
        "/vercel/sandbox",
        "--json",
        "--output-last-message",
        "<private>/final-output.md",
        "-",
      ]
    `);
  });
});
