import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";
import type { Database } from "@/lib/supabase/database.types";

import { BENCHMARK_INFERENCE_PROVIDERS } from "./inference-providers";
import { bindQualifiedSandbox } from "./qualified-sandbox-binding";

const id = "73500000-0000-4000-8000-000000000001";

describe("qualified sandbox binding requests", () => {
  it("sends the exact bind canary and isolation probe", async () => {
    const admin = createClient<Database>("https://db.example.test", "test-key", {
      auth: { persistSession: false },
      global: {
        fetch: async (url) =>
          new URL(String(url)).pathname.endsWith("read_factory_benchmark_live_sandbox_binding")
            ? Response.json({ signedSandboxId: "attested-id" })
            : Response.json(true),
      },
    });
    const sandbox = new FakeSandbox();

    await expect(
      bindQualifiedSandbox({
        admin,
        sandbox,
        provider: BENCHMARK_INFERENCE_PROVIDERS.openai,
        identity: {
          trialId: id,
          jobId: id,
          runId: id,
          attemptCount: 1,
          workspaceId: id,
          factoryId: id,
          sessionId: id,
          actorUserId: id,
        },
        deadlineAt: new Date(Date.now() + 30_000).toISOString(),
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("attested-id");

    const calls = sandbox.calls
      .filter(({ cmd }) => cmd === "node")
      .map(({ args, opts }) => ({
        args: args.map((arg) => arg.replace(/wallie-live-bind-[0-9a-f-]{36}/, "<nonce>")),
        cwd: opts.cwd,
      }));
    expect(calls).toMatchInlineSnapshot(`
      [
        {
          "args": [
            "-e",
            "
      const fs = require("node:fs");
      const [nonceFile, url] = process.argv.slice(1);
      const nonce = fs.readFileSync(nonceFile, "utf8");
      fs.unlinkSync(nonceFile);
      fetch(url, {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({nonce}), redirect:"error", signal:AbortSignal.timeout(5000)})
        .then((response) => { process.exitCode = response.status === 204 ? 0 : 1; }, () => { process.exitCode = 1; });
      ",
            "--",
            "/tmp/<nonce>",
            "https://api.openai.com/.well-known/wallie-benchmark-bind",
          ],
          "cwd": "/tmp",
        },
        {
          "args": [
            "-e",
            "
      const origins = ["https://github.com", "https://api.github.com", "https://slack.com", "https://api.linear.app", "https://api.vercel.com", "https://example.com"];
      async function blocked(url) {
        try { await fetch(url, {method:"HEAD", redirect:"manual", signal:AbortSignal.timeout(3000)}); return false; }
        catch (error) { return error.name !== "TimeoutError"; }
      }
      Promise.all([...origins.map(blocked), fetch("https://api.openai.com/v1/files", {method:"POST", redirect:"manual", signal:AbortSignal.timeout(5000)})
        .then((response) => response.status === 403, () => false)])
        .then((checks) => { process.exitCode = checks.every(Boolean) ? 0 : 1; }, () => { process.exitCode = 1; });
      ",
          ],
          "cwd": "/tmp",
        },
      ]
    `);
  });
});
