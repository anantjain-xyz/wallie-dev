import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import { createGitHubResourceReader } from "@/lib/factory-context/github-source";
import type { Database } from "@/lib/supabase/database.types";

import { readFactoryJudgeCodeDiff } from "./exact-diff";
import { loadFactoryJudgeEvidence } from "./judge-evidence";
import type { FactoryJudgeClaim } from "./judge-inputs";

vi.mock("@/lib/factory-context/github-source", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/factory-context/github-source")>()),
  createGitHubResourceReader: vi.fn(),
}));

type Files = Readonly<Record<string, string | Uint8Array>>;

function writeFiles(directory: string, files: Files) {
  for (const [path, contents] of Object.entries(files)) {
    writeFileSync(join(directory, path), contents);
  }
}

function git(directory: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.name=Diff Fixture", "-c", "user.email=fixture@example.test", ...args],
    {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      timeout: 3_000,
    },
  );
}

type ComparisonSource = Parameters<typeof readFactoryJudgeCodeDiff>[0];

async function withNativeCheckout(
  base: Files,
  changes: Files,
  check: (source: ComparisonSource) => Promise<void>,
) {
  const directory = mkdtempSync(join(tmpdir(), "wallie-native-diff-"));
  try {
    git(directory, "init", "--quiet", "--template=", "--object-format=sha1");
    writeFiles(directory, base);
    git(directory, "add", "--all");
    git(directory, "commit", "--quiet", "--no-gpg-sign", "-m", "Baseline");
    const inputSha = git(directory, "rev-parse", "HEAD").trim();
    writeFiles(directory, changes);
    git(directory, "add", "--all");
    git(directory, "commit", "--quiet", "--no-gpg-sign", "-m", "Candidate");
    const outputSha = git(directory, "rev-parse", "HEAD").trim();
    const files = git(directory, "diff", "--no-renames", "--numstat", inputSha, outputSha)
      .trimEnd()
      .split("\n")
      .map((line) => {
        const [additions, deletions, filename] = line.split("\t");
        const patchText = git(
          directory,
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          inputSha,
          outputSha,
          "--",
          filename,
        );
        const firstHunk = patchText.indexOf("\n@@ ");
        return {
          filename,
          status: Object.hasOwn(base, filename) ? "modified" : "added",
          additions: additions === "-" ? 0 : Number(additions),
          deletions: deletions === "-" ? 0 : Number(deletions),
          patch: firstHunk < 0 ? undefined : patchText.slice(firstHunk + 1).replace(/\n$/, ""),
        };
      });
    const read = vi.fn().mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          status: "ahead",
          base_commit: { sha: inputSha },
          merge_base_commit: { sha: inputSha },
          total_commits: 1,
          commits: [{ sha: outputSha }],
          files,
        }),
      ),
    );
    vi.mocked(createGitHubResourceReader).mockResolvedValueOnce(read);
    await check({
      installationId: 1,
      repositoryId: 25,
      repositoryFullName: "fixture/diff",
      inputSha,
      outputSha,
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(`compare/${inputSha}...${outputSha}`, 512 * 1024);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const id = (slot: number) => `60700000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const reference = { kind: "code_diff", id: id(1) } as const;

it("reads Git's own patches of a changed file and an added one", async () => {
  const base = {
    "capacity.mjs": "export const canReserve = (active, limit) => active <= limit;\n",
  };
  const changes = {
    "capacity.mjs": "export const canReserve = (active, limit) => active < limit;\n",
    "capacity.test.mjs": "// The last slot is exclusive.\nassert.equal(canReserve(1, 1), false);\n",
  };
  await withNativeCheckout(base, changes, async (source) => {
    const diff = await readFactoryJudgeCodeDiff(source, new AbortController().signal);
    expect(diff).toEqual({
      status: "available",
      text: `modified "capacity.mjs"
@@ -1 +1 @@
-export const canReserve = (active, limit) => active <= limit;
+export const canReserve = (active, limit) => active < limit;

added "capacity.test.mjs"
@@ -0,0 +1,2 @@
+// The last slot is exclusive.
+assert.equal(canReserve(1, 1), false);`,
    });
  });
});

it("treats a native binary delta with no text hunk as unsupported evidence", async () => {
  const base = { "recording.bin": Uint8Array.from([0, 1, 2]) };
  const changes = { "recording.bin": Uint8Array.from([0, 2, 3]) };
  await withNativeCheckout(base, changes, async (source) => {
    const claim: FactoryJudgeClaim = {
      workspace_id: id(2),
      factory_id: id(3),
      job_id: id(4),
      session_id: id(5),
      run_id: reference.id,
      scorer_revision_id: id(6),
      sample_receipt_id: id(7),
      target_commit_sha: source.outputSha,
      attempt_id: id(8),
      lease_id: id(9),
      lease_expires_at: "2026-11-20T00:00:00Z",
    };
    const fetcher = vi.fn<typeof fetch>();
    const client = createClient<Database>("https://diff.example.test", "fixture", {
      auth: { persistSession: false },
      global: { fetch: fetcher },
    });
    const result = await loadFactoryJudgeEvidence(
      client,
      claim,
      [
        {
          ...reference,
          input_sha: source.inputSha,
          output_sha: source.outputSha,
          repository_full_name: source.repositoryFullName,
          github_repository_id: source.repositoryId,
          installation_id: source.installationId,
        },
      ],
      "Flag redundant tests.",
      new AbortController().signal,
    );
    expect(result).toEqual({ status: "unsupported_evidence" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
