import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecHandle, SandboxExecOptions } from "@/lib/sandbox/types";

import {
  captureCommittedSourceCheckpoint,
  captureSourceCheckpoint,
  SOURCE_CAPTURE_STEPS,
  type SourceCheckpoint,
} from "./source-checkpoint";
import { SourcePreservationError, sourcePreservationDiagnostic } from "./source-delivery";

/** One real repository, returned to its base commit and configuration between captures. */
class Checkout {
  readonly sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  private base = this.git("rev-parse", "HEAD");

  git(...args: string[]): string {
    return this.bytes(...args)
      .toString("utf8")
      .trim();
  }

  bytes(...args: string[]): Buffer {
    return execFileSync("git", args, {
      cwd: this.sandbox.repoPath,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  path(name: string): string {
    return join(this.sandbox.repoPath, name);
  }

  write(name: string, data: string | Uint8Array, mode?: number): void {
    mkdirSync(dirname(this.path(name)), { recursive: true });
    writeFileSync(this.path(name), data, { mode });
  }

  commit(message = "Fixture source"): string {
    this.git("add", "--all", "--force");
    this.git("commit", "-qm", message);
    return this.git("rev-parse", "HEAD");
  }

  reset(): string {
    this.write(".git/config", "[core]\n\trepositoryformatversion = 0\n");
    rmSync(this.path(".git/index"), { force: true });
    rmSync(this.path(".git/info/attributes"), { force: true });
    this.git("reset", "-q", "--hard", this.base);
    this.git("clean", "-ffdxq");
    this.git("config", "user.name", "Fixture");
    this.git("config", "user.email", "fixture@example.com");
    return this.base;
  }

  capture(baseSha: string, sensitiveValues?: string[]): Promise<SourceCheckpoint> {
    return captureSourceCheckpoint({ sandbox: this.sandbox, baseSha, sensitiveValues });
  }
}

let checkout: Checkout | undefined;
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await checkout?.sandbox.stop();
  checkout = undefined;
});

/** "bundle", "unchanged", or the class name of the refusal. */
const outcome = (capture: Promise<SourceCheckpoint>): Promise<string> =>
  capture.then(
    ({ kind }) => kind,
    (error: Error) => error.name,
  );

const name = fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/);
const directories = fc.array(name, { maxLength: 2 }).map((parts) => parts.join("/"));
const under = (directory: string, file: string) => (directory ? `${directory}/${file}` : file);

describe("runtime material in a source checkpoint", () => {
  const rootFiles = ["prompt.txt", "auth.json", "codex/auth.json", "data/opencode/auth.json"];
  const files = [".git-credentials", ".env", ".env.local", ".env.production.local"];
  const runtimeDirectories = [
    ".wallie-runner-copy",
    "wallie-codex-x",
    "wallie-claude-code-x",
    "wallie-cursor-x",
    "wallie-opencode-x",
    ".codex",
    ".claude",
    ".cursor",
    ".config/opencode",
    ".local/share/opencode",
  ];
  /** One path for every reserved name; all but the root files can be nested anywhere. */
  const reservedPaths = fc
    .tuple(fc.array(directories, { minLength: 14, maxLength: 14 }), name)
    .map(([parents, file]) => [
      ...rootFiles,
      ...[...files, ...runtimeDirectories.map((directory) => `${directory}/${file}`)].map(
        (path, index) => under(parents[index]!, path),
      ),
    ]);
  const placements = ["untracked", "staged", "committed", "reverted"] as const;

  // Fix: f0ffe04a (#575)
  it("a new file at any reserved runtime path is refused, untracked, staged, committed or reverted, and ordinary paths are not", async () => {
    checkout = new Checkout();
    const repo = checkout;
    await fc.assert(
      fc.asyncProperty(
        reservedPaths,
        fc.nat({ max: placements.length - 1 }),
        name,
        async (reserved, offset, directory) => {
          for (const [index, path] of reserved.entries()) {
            const placement = placements[(index + offset) % placements.length]!;
            const baseSha = repo.reset();
            repo.write(path, "synthetic runtime material");
            if (placement === "staged") repo.git("add", "--force", "--", path);
            if (placement === "committed" || placement === "reverted") repo.commit();
            if (placement === "reverted") repo.git("revert", "--no-edit", "HEAD");
            expect(await outcome(repo.capture(baseSha)), `${placement} ${path}`).toBe(
              "UnsafeRuntimeCheckpointError",
            );
          }
          const baseSha = repo.reset();
          for (const file of ["prompt.txt", "auth.json", ".env.example", "codex.md", "wallie"])
            repo.write(`${directory}/${file}`, "ordinary source");
          expect(await outcome(repo.capture(baseSha)), "ordinary paths").toBe("bundle");
        },
      ),
      // Each run covers every reserved name; captures start real processes.
      { numRuns: 1, endOnFailure: true },
    );
  }, 60_000);

  // Fix: f0ffe04a (#575)
  it("a registered value of 8 or more characters is refused raw, URL-encoded or JSON-escaped, in any new file, name or commit", async () => {
    checkout = new Checkout();
    const repo = checkout;
    const encodings = {
      raw: (value: string) => value,
      url: encodeURIComponent,
      json: (value: string) => JSON.stringify(value).slice(1, -1),
    };
    const secret = fc
      .tuple(
        fc.constantFrom('"', "\\", "/", " ", "é", "\n", "-"),
        fc.string({ unit: "grapheme", minLength: 6, maxLength: 24 }),
      )
      .map(([separator, text]) => `k${separator}${text}7Z`);
    await fc.assert(
      fc.asyncProperty(
        secret,
        fc.stringMatching(/^[A-Za-z0-9_-]{8,40}$/),
        fc.constantFrom<keyof typeof encodings>("raw", "url", "json"),
        fc.tuple(fc.uint8Array({ maxLength: 64 }), fc.uint8Array({ maxLength: 64 })),
        async (value, plain, encoding, [before, after]) => {
          const copied = Buffer.concat([before, Buffer.from(encodings[encoding](value)), after]);
          const placements: Record<string, () => void> = {
            "file content": () => repo.write("notes.bin", copied),
            "reverted commit": () => {
              repo.write("notes.bin", copied);
              repo.commit();
              repo.git("revert", "--no-edit", "HEAD");
            },
            "file name": () => repo.write(`src/${plain}.ts`, "safe"),
            "commit message": () => {
              repo.write("safe.ts", "safe");
              repo.commit(`Use ${plain}`);
            },
          };
          for (const [placement, place] of Object.entries(placements)) {
            const baseSha = repo.reset();
            place();
            expect(await outcome(repo.capture(baseSha, [value, plain])), placement).toBe(
              "UnsafeRuntimeCheckpointError",
            );
          }
        },
      ),
      { numRuns: 3, endOnFailure: true },
    );
  }, 60_000);
});

describe("source hidden from git", () => {
  /** Each makes `git status` report a clean tree although `file` changed from `before` to `after`. */
  const hidingPlaces: Record<
    string,
    (repo: Checkout, file: string, before: Uint8Array, after: Uint8Array) => string
  > = {
    "assume-unchanged": (repo, file, before, after) => {
      repo.write(file, before);
      const baseSha = repo.commit();
      repo.git("update-index", "--assume-unchanged", "--", file);
      repo.write(file, after);
      return baseSha;
    },
    "skip-worktree": (repo, file, before, after) => {
      repo.write(file, before);
      const baseSha = repo.commit();
      repo.git("update-index", "--skip-worktree", "--", file);
      repo.write(file, after);
      return baseSha;
    },
    ignoreStat: (repo, file, before, after) => {
      repo.git("config", "core.ignoreStat", "true");
      repo.write(file, before);
      const baseSha = repo.commit();
      repo.write(file, after);
      return baseSha;
    },
    "matching stat data": (repo, file, before, after) => {
      const timestamp = new Date("2020-01-01T00:00:00Z");
      repo.git("config", "core.trustctime", "false");
      repo.git("config", "core.checkStat", "minimal");
      repo.write(file, before);
      utimesSync(repo.path(file), timestamp, timestamp);
      const baseSha = repo.commit();
      repo.write(file, after);
      utimesSync(repo.path(file), timestamp, timestamp);
      return baseSha;
    },
    fsmonitor: (repo, file, before, after) => {
      repo.write(file, before);
      const baseSha = repo.commit();
      repo.write(".git/quiet-monitor", '#!/bin/sh\nprintf "token\\0"\n', 0o755);
      repo.git("config", "core.fsmonitor", ".git/quiet-monitor");
      repo.git("status", "--porcelain");
      repo.git("status", "--porcelain");
      repo.write(file, after);
      return baseSha;
    },
    "untracked cache": (repo, file, _before, after) => {
      const directory = dirname(repo.path(file));
      const timestamp = new Date("2020-01-01T00:00:00Z");
      repo.write(join(dirname(file), "tracked.txt"), "tracked\n");
      const baseSha = repo.commit();
      repo.git("config", "core.trustctime", "false");
      repo.git("config", "core.checkStat", "minimal");
      repo.git("config", "core.untrackedCache", "true");
      utimesSync(directory, timestamp, timestamp);
      repo.git("status", "--porcelain");
      repo.git("status", "--porcelain");
      repo.write(file, after);
      utimesSync(directory, timestamp, timestamp);
      expect(statSync(directory).mtimeMs).toBe(timestamp.getTime());
      return baseSha;
    },
  };

  // Fix: 61eff9b3 (#596)
  it("an edit hidden by index flags, cached stat data, a filesystem monitor or the untracked cache is captured exactly or capture fails", async () => {
    checkout = new Checkout();
    const repo = checkout;
    const edit = fc
      .tuple(
        fc.uint8Array({ minLength: 1, maxLength: 200 }),
        fc.nat({ max: 199 }),
        fc.integer({ min: 1, max: 255 }),
      )
      .map(([before, index, delta]) => {
        const after = Uint8Array.from(before);
        after[index % after.length] = (after[index % after.length]! + delta) % 256;
        return { before, after };
      });
    await fc.assert(
      fc.asyncProperty(edit, name, async ({ before, after }, file) => {
        for (const [place, hide] of Object.entries(hidingPlaces)) {
          repo.reset();
          const baseSha = hide(repo, `src/${file}.bin`, before, after);
          expect(repo.git("status", "--porcelain"), `${place} hides the edit`).toBe("");
          const captured = await repo.capture(baseSha).catch((error: Error) => error);
          if (captured instanceof Error) continue;
          const files = repo.git("ls-tree", "-r", "--name-only", captured.headSha);
          expect(files, place).toContain(`src/${file}.bin`);
          expect(
            repo.bytes("show", `${captured.headSha}:src/${file}.bin`).equals(Buffer.from(after)),
            `${place}: checkpoint has the edited bytes`,
          ).toBe(true);
        }
      }),
      { numRuns: 2, endOnFailure: true },
    );
  }, 60_000);

  // Fix: 61eff9b3 (#596)
  it("a captured file is byte-identical under every line-ending setting and content-changing attribute, or the attribute is refused", async () => {
    checkout = new Checkout();
    const repo = checkout;
    const plain = "a\r\nb\n$Id: 0a1b $\n";
    const content = fc
      .array(fc.constantFrom("\r\n", "\n", "\r", "$Id$", "$Id: 1f $", "text", "é", "\t"), {
        maxLength: 12,
      })
      .map((parts) => [plain, ...parts].join(""));
    const attributes = [
      "text",
      "text=auto",
      "eol=lf",
      "eol=crlf",
      "crlf",
      "ident",
      "working-tree-encoding=UTF-16LE",
      "filter=mask",
    ];
    const settings = [
      ["core.autocrlf", "true"],
      ["core.autocrlf", "input"],
      ["core.eol", "crlf"],
    ] as const;
    const located = fc.constantFrom(".gitattributes", ".git/info/attributes");
    await fc.assert(
      fc.asyncProperty(content, located, async (text, location) => {
        for (const attribute of attributes) {
          const baseSha = repo.reset();
          repo.git("config", "filter.mask.clean", "tr a-z A-Z");
          repo.write(location, `*.txt ${attribute}\n`);
          repo.write("source.txt", text);
          const captured = await repo.capture(baseSha).catch((error: Error) => error);
          if (captured instanceof Error)
            expect(captured.name, attribute).toBe("UnsupportedSourceTransformError");
          else
            expect(
              repo.bytes("show", `${captured.headSha}:source.txt`).toString("utf8"),
              attribute,
            ).toBe(text);
        }
        for (const [key, value] of settings) {
          const baseSha = repo.reset();
          repo.git("config", key, value);
          repo.write("source.txt", text);
          const captured = await repo.capture(baseSha);
          expect(
            repo.bytes("show", `${captured.headSha}:source.txt`).toString("utf8"),
            `${key}=${value}`,
          ).toBe(text);
        }
      }),
      {
        numRuns: 2,
        endOnFailure: true,
        // Git converts no line ending in a file with a lone \r, so one run never has it.
        examples: [[plain, ".gitattributes"]],
      },
    );
  }, 60_000);
});

type FakeExec = (cmd: string, args: string[], options: SandboxExecOptions) => SandboxExecHandle;
const finished = (exitCode: number, stdout = "", stderr = ""): SandboxExecHandle => ({
  logs: async function* () {},
  output: async () => ({ stdout, stderr }),
  exitCode: Promise.resolve(exitCode),
  kill: async () => undefined,
});
const scripted = (exec: FakeExec, writeFile: () => Promise<void> = async () => undefined) => ({
  repoPath: "/vercel/sandbox",
  exec: async (cmd: string, args: string[], options: SandboxExecOptions = {}) =>
    exec(cmd, args, options),
  writeFile,
});

describe("cleanup after capture", () => {
  // Fix: bca957c7 (#622)
  it("capture settles within ten seconds of its last step when the cleanup command never returns", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
      return controller.signal;
    });
    const sha = fc.stringMatching(/^[a-f0-9]{40}$/);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("nothing", "mkdir", "bash", "output"),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 1, max: 255 }),
        sha,
        sha,
        async (failsAt, committed, scoped, startHangs, exitCode, baseSha, headSha) => {
          fc.pre(baseSha !== headSha);
          const cleanups: string[][] = [];
          const sandbox = scripted((cmd, args, { signal }) => {
            if (cmd === "mkdir") return finished(failsAt === "mkdir" ? 1 : 0);
            if (cmd === "bash")
              return finished(
                failsAt === "bash" ? exitCode : 0,
                failsAt === "output" ? "garbage" : `UNCHANGED\n${baseSha}\n`,
              );
            cleanups.push(args);
            const hung = new Promise<never>((_resolve, reject) => {
              signal?.addEventListener("abort", () => reject(signal.reason as Error));
            });
            return { ...finished(0), exitCode: hung };
          });
          const exec = sandbox.exec;
          if (startHangs)
            sandbox.exec = async (cmd, args, options) => {
              const handle = await exec(cmd, args, options);
              if (cmd === "rm") await handle.exitCode;
              return handle;
            };
          const input = {
            sandbox,
            baseSha,
            sensitiveValues: scoped ? ["private value"] : [],
            ...(scoped ? { scopedCredential: true as const } : {}),
          };
          let settled = false;
          const capture = (
            committed
              ? captureCommittedSourceCheckpoint({ ...input, headSha })
              : captureSourceCheckpoint(input)
          )
            .catch(() => undefined)
            .finally(() => (settled = true));
          await vi.advanceTimersByTimeAsync(10_000);
          // A committed capture whose script succeeds has already removed its directory there.
          const scriptSucceeded = failsAt === "output" || failsAt === "nothing";
          expect(cleanups).toHaveLength(committed && !scoped && scriptSucceeded ? 0 : 1);
          expect(settled, "capture settled although cleanup hangs").toBe(true);
          await capture;
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("shell startup files", () => {
  // Fix: 16a06cc8 (#986)
  it("bash startup and logout files of the sandbox image change neither the outcome nor the output of a capture", async () => {
    checkout = new Checkout();
    const repo = checkout;
    const home = repo.path(".git/home");
    const startup = join(home, "bash-env");
    const image = Object.assign(Object.create(repo.sandbox) as FakeSandbox, {
      exec: (cmd: string, args: string[], options: SandboxExecOptions = {}) =>
        repo.sandbox.exec(cmd, args, {
          ...options,
          env: { HOME: home, BASH_ENV: startup, ...options.env },
        }),
    });
    const breaking = fc.oneof(
      fc.integer({ min: 1, max: 255 }).map((code) => `exit ${code}\n`),
      name.map((text) => `echo ${text}; exit 1\n`),
    );
    const harmless = fc.oneof(
      name.map((text) => `echo ${text}\n`),
      name.map((text) => `echo ${text} >&2\n`),
      fc.constant(""),
    );
    const scenario = fc.constantFrom("unchanged", "bundle", "refused");
    await fc.assert(
      fc.asyncProperty(scenario, breaking, harmless, async (kind, bad, good) => {
        const baseSha = repo.reset();
        if (kind !== "unchanged") {
          repo.write(kind === "refused" ? "prompt.txt" : "source.ts", "source");
          repo.commit();
        }
        const run = () =>
          captureSourceCheckpoint({ sandbox: image, baseSha }).then(
            ({ kind: captured, headSha }) => ({ captured, headSha }),
            (error: Error) => ({ refused: error.name }),
          );
        const files = [".bash_profile", ".bashrc", ".bash_logout", "bash-env"];
        mkdirSync(home, { recursive: true });
        for (const file of files) writeFileSync(join(home, file), "");
        const expected = await run();
        for (const broken of [".bash_profile", ".bash_logout", "bash-env"]) {
          for (const file of files) writeFileSync(join(home, file), file === broken ? bad : good);
          expect(await run(), `${broken}: ${bad}`).toEqual(expected);
        }
      }),
      { numRuns: 3, endOnFailure: true },
    );
  }, 60_000);
});

describe("a capture that fails without a typed reason", () => {
  // Fix: bc3d6577 (#985)
  it("is recorded with its stage, failing part and exit code or error class, and none of the sandbox's own text", async () => {
    const canary = fc.stringMatching(/^[a-z]{4}[0-9]{8}$/).map((text) => `secret ${text}`);
    const errorClass = fc.constantFrom("TypeError", "SandboxApiError", "TimeoutError");
    const part = fc.constantFrom("directory", "refused directory", "runtime-values", "transport");
    const untypedExit = fc.integer({ min: 1, max: 255 }).filter((code) => code < 43 || code > 47);
    await fc.assert(
      fc.asyncProperty(
        canary,
        errorClass,
        fc.oneof(part, fc.constantFrom("script", "output")),
        fc.option(fc.constantFrom(...SOURCE_CAPTURE_STEPS), { nil: undefined }),
        untypedExit,
        async (secret, errorName, failing, step, exitCode) => {
          const failure = Object.assign(new Error(`provider said ${secret}`), { name: errorName });
          const sandbox = scripted(
            (cmd) => {
              if (cmd === "mkdir" && failing === "refused directory")
                return finished(exitCode, secret, secret);
              if (cmd === "mkdir" && failing === "directory") throw failure;
              if (cmd === "bash" && failing === "transport") throw failure;
              if (cmd === "bash" && failing === "script")
                return finished(
                  exitCode,
                  secret,
                  `fatal: ${secret}\n${step ? `wallie-capture-step=${step}\n` : ""}`,
                );
              return finished(0, `${secret}\n${secret}`, secret);
            },
            async () => {
              if (failing === "runtime-values") throw failure;
            },
          );
          const error: unknown = await captureSourceCheckpoint({
            sandbox,
            baseSha: "a".repeat(40),
            sensitiveValues: [secret],
          }).then(
            () => undefined,
            (reason: unknown) => reason,
          );
          const recorded = new SourcePreservationError(
            false,
            undefined,
            sourcePreservationDiagnostic("capture", error),
          ).message;
          const detail = {
            directory: `failure=directory error=${errorName}`,
            "refused directory": `failure=directory exit=${exitCode}`,
            "runtime-values": `failure=runtime-values error=${errorName}`,
            transport: `failure=transport error=${errorName}`,
            script: `failure=script step=${step ?? "unknown"} exit=${exitCode}`,
            output: "failure=output",
          }[failing];
          expect(recorded).toContain(` Diagnostic: stage=capture ${detail}.`);
          expect(recorded).not.toContain(secret.slice("secret ".length));
          expect(recorded.length).toBeLessThan(400);
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: bc3d6577 (#985)
  it("names the step in which any git command of the real capture script failed, and repeats none of its output", async () => {
    checkout = new Checkout();
    const repo = checkout;
    const directory = repo.path(".git/failing");
    const realGit = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    /** The first step that runs each command. */
    const firstStep: Record<string, (typeof SOURCE_CAPTURE_STEPS)[number]> = {
      "ls-files": "index-flags",
      "update-index": "index-refresh",
      diff: "list-changes",
      add: "stage-changes",
      commit: "commit",
      "rev-parse": "read-head",
      "rev-list": "history-paths",
      "cat-file": "history-lfs",
      "update-ref": "bundle",
      bundle: "bundle",
    };
    const untypedExit = fc.integer({ min: 1, max: 255 }).filter((code) => code < 43 || code > 47);
    await fc.assert(
      fc.asyncProperty(
        untypedExit,
        fc.stringMatching(/^[a-z]{4}[0-9]{8}$/),
        async (exitCode, secret) => {
          for (const [command, step] of Object.entries(firstStep)) {
            const baseSha = repo.reset();
            repo.write("source.ts", "source");
            repo.write(
              ".git/failing/git",
              `#!/bin/sh
for arg; do
  [ "$arg" = ${command} ] && { echo "fatal: ${secret}" >&2; exit ${exitCode}; }
done
exec ${realGit} "$@"
`,
              0o755,
            );
            const sandbox = Object.assign(Object.create(repo.sandbox) as FakeSandbox, {
              exec: (cmd: string, args: string[], options: SandboxExecOptions = {}) =>
                repo.sandbox.exec(cmd, args, {
                  ...options,
                  env: { ...options.env, PATH: `${directory}:${process.env.PATH}` },
                }),
            });
            const error: unknown = await captureSourceCheckpoint({ sandbox, baseSha }).catch(
              (reason: unknown) => reason,
            );
            const recorded = new SourcePreservationError(
              false,
              undefined,
              sourcePreservationDiagnostic("capture", error),
            ).message;
            expect(recorded, command).toContain(
              ` Diagnostic: stage=capture failure=script step=${step} exit=${exitCode}.`,
            );
            expect(recorded).not.toContain(secret);
          }
        },
      ),
      { numRuns: 2, endOnFailure: true },
    );
  }, 60_000);
});
