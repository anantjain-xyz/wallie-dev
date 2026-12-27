import "server-only";

import { createHash, randomUUID } from "node:crypto";

import {
  ScopedCredentialCleanupError,
  verifyScopedCredentialCleanup,
} from "@/lib/agent-runner/scoped-credentials";
import { runBufferedSandboxCommand, shellQuote } from "@/lib/sandbox/command";
import { WALLIE_GIT_IDENTITY_ENV } from "@/lib/sandbox/commit-author";
import type { SandboxCommandResult, SandboxHandle } from "@/lib/sandbox/types";

export const SOURCE_CHECKPOINT_BUCKET = "session-source-checkpoints";
export const MAX_SOURCE_CHECKPOINT_BYTES = 4 * 1024 * 1024;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
export const SOURCE_CHECKPOINT_REF = "refs/heads/wallie-source-checkpoint";

export class UnsupportedLfsCheckpointError extends Error {
  constructor() {
    super("Changed Git LFS files cannot be preserved by source checkpoints.");
    this.name = "UnsupportedLfsCheckpointError";
  }
}

export class UnsupportedSubmoduleCheckpointError extends Error {
  constructor() {
    super("Changed Git submodules cannot be preserved by source checkpoints.");
    this.name = "UnsupportedSubmoduleCheckpointError";
  }
}

export class UnsafeRuntimeCheckpointError extends Error {
  constructor() {
    // Neither paths nor matched values are safe to include in this error.
    super("Source checkpoint contains known sensitive material.");
    this.name = "UnsafeRuntimeCheckpointError";
  }
}

/** A reserved path was added or edited, whatever the file holds. */
export class ReservedPathCheckpointError extends Error {
  constructor() {
    // The path itself is repository content: never include it here.
    super("Source checkpoint adds or changes a reserved runtime path.");
    this.name = "ReservedPathCheckpointError";
  }
}

export class UnsupportedSourceTransformError extends Error {
  constructor() {
    super("Source checkpoints do not support Git content filters or normalization attributes.");
    this.name = "UnsupportedSourceTransformError";
  }
}

/**
 * Fixed names for the phases of the in-sandbox capture script. The script
 * reports only one of these on failure; sandbox output never leaves capture.
 */
export const SOURCE_CAPTURE_STEPS = [
  "setup",
  "index-flags",
  "attributes",
  "index-refresh",
  "list-changes",
  "reserved-paths",
  "stage-changes",
  "runtime-values",
  "commit",
  "recheck-index-flags",
  "recheck-attributes",
  "recheck-index-refresh",
  "recheck-status",
  "read-head",
  "unchanged-verify",
  "committed-base",
  "history-paths",
  "history-lfs",
  "history-runtime-values",
  "bundle",
  "bundle-size",
  "final-head",
  "final-index-flags",
  "final-attributes",
  "final-index-refresh",
  "final-status",
  "emit",
] as const;
export type SourceCaptureStep = (typeof SOURCE_CAPTURE_STEPS)[number];

/**
 * Where an untyped capture failed. Only fixed codes, exit statuses and error
 * class names: never sandbox output, provider messages, paths or source bytes.
 */
export type SourceCaptureFailure =
  | { kind: "input" }
  | { kind: "directory"; exitCode?: number; errorName?: string }
  | { kind: "runtime-values"; errorName?: string }
  | { kind: "transport"; errorName?: string }
  | { kind: "script"; step: SourceCaptureStep | "unknown"; exitCode: number }
  | { kind: "output" };

export class SourceCaptureError extends Error {
  constructor(
    message: string,
    readonly failure: SourceCaptureFailure,
  ) {
    super(message);
    this.name = "SourceCaptureError";
  }
}

const CAPTURE_FAILED = "Could not preserve the source checkpoint.";
const STEP_MARKER = "wallie-capture-step=";
const knownSteps = new Set<string>(SOURCE_CAPTURE_STEPS);
const SAFE_ERROR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** An error's class name is code-defined; its message may echo provider payloads. */
export function errorClassName(error: unknown): string | undefined {
  const name = error instanceof Error ? error.name : undefined;
  return name && SAFE_ERROR_NAME.test(name) ? name : undefined;
}

/** The script's exit trap prints the last step it entered; anything else reads as unknown. */
function failedCaptureStep(stderr: string): SourceCaptureStep | "unknown" {
  let step: SourceCaptureStep | "unknown" = "unknown";
  for (const line of stderr.split("\n")) {
    if (!line.startsWith(STEP_MARKER)) continue;
    const name = line.slice(STEP_MARKER.length).trim();
    step = knownSteps.has(name) ? (name as SourceCaptureStep) : "unknown";
  }
  return step;
}

const step = (name: SourceCaptureStep) => `wallie_step=${name}`;

/**
 * check-attr only reads attribute declarations: it never invokes a clean/smudge
 * filter. Inspect HEAD, index and nonignored paths against both index and worktree
 * attributes (including info/global attributes) before any content-aware Git
 * command could replace the actual bytes with a normalized representation.
 */
export const RAW_SOURCE_ATTRIBUTES_ASSERTION = String.raw`
function assertRawSourceAttributes(gitConfig = ['-c','core.fsmonitor=false','-c','core.ignoreStat=false','-c','core.trustctime=true','-c','core.checkStat=default','-c','core.untrackedCache=false','-c','core.autocrlf=false','-c','core.eol=lf'], cachedOnly = false) {
  const { spawnSync } = require('node:child_process');
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  function git(args, input, env) {
    const result = spawnSync('git',[...gitConfig,...args],{input,env,maxBuffer:16777216});
    if(result.error || result.status !== 0) throw new Error('Source attributes unavailable');
    return result.stdout;
  }
  function assertNoTransforms(output) {
    // --all omits absent attributes but retains literal values named
    // "unspecified" or "unset", which named queries cannot distinguish from
    // their special states. Reject every declaration conservatively.
    const fields = output.toString('utf8').split('\0');
    if(fields.pop() !== '' || fields.length % 3 !== 0) throw new Error('Source attributes unavailable');
    for(let index=2;index<fields.length;index+=3) {
      if(['filter','text','eol','ident','working-tree-encoding','crlf'].includes(fields[index-1])) throw new Error('Source transforms unsupported');
    }
  }
  if (cachedOnly) {
    const paths = git(['ls-files','--cached','-z']);
    assertNoTransforms(git(['check-attr','--cached','-z','--stdin','--all'],paths));
    return;
  }
  const paths = Buffer.concat([
    git(['ls-files','--cached','--others','--exclude-standard','-z']),
    git(['ls-tree','-r','--name-only','-z','HEAD'])
  ]);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'wallie-source-attributes-'));
  try {
    // A fresh verification index initially reads HEAD attributes, even if the
    // real index stages their removal and the worktree file is absent. Inspect
    // that third source too, before any fresh-index add can invoke a filter.
    const headEnv = {...process.env,GIT_INDEX_FILE:path.join(directory,'index')};
    git(['read-tree','HEAD'],undefined,headEnv);
    for(const mode of [{args:[]},{args:['--cached']},{args:['--cached'],env:headEnv}]) {
      assertNoTransforms(git(['check-attr',...mode.args,'-z','--stdin','--all'],paths,mode.env));
    }
  } finally { fs.rmSync(directory,{recursive:true,force:true}); }
}
`;

/**
 * Read exact Git objects, including symlink targets, rather than following paths
 * in the working tree. Match only caller-supplied runtime material; this is not
 * a general secret detector. Streaming retains enough overlap for split values
 * without buffering arbitrarily large source files.
 */
const CHECK_SENSITIVE_OBJECTS = String.raw`
const { readFileSync } = require("node:fs");
const { spawn } = require("node:child_process");
const values = JSON.parse(readFileSync(process.argv[1], "utf8"));
const variants = values.flatMap((value) => {
  const result = [value, JSON.stringify(value).slice(1, -1)];
  try { result.push(encodeURIComponent(value)); } catch { /* Invalid Unicode still has its raw variant. */ }
  return result;
});
const patterns = [...new Set(variants)].map((value) => Buffer.from(value));
const overlap = Math.max(0, ...patterns.map((pattern) => pattern.length - 1));
const records = readFileSync(0, "utf8").split(process.argv[2] === "index" ? "\0" : "\n");
const objects = new Map();
let unsafePath = false;
if (process.argv[2] === "index") {
  for (let index = 0; index + 1 < records.length; index += 2) {
    const fields = records[index].split(" ");
    if (fields[1] !== "160000" && fields[1] !== "000000") {
      objects.set(fields[3], "blob");
      if (patterns.some((pattern) => Buffer.from(records[index + 1]).includes(pattern))) unsafePath = true;
    }
  }
} else {
  for (const record of records) {
    const [object, type] = record.split(" ");
    if (["blob", "tree", "commit"].includes(type)) objects.set(object, type);
  }
}
async function check(object, type) {
  if (!/^[a-f0-9]{40}$/.test(object)) throw new Error("Invalid object");
  const process = spawn("git", ["cat-file", type, object], { stdio: ["ignore", "pipe", "ignore"] });
  const completion = new Promise((resolve, reject) => {
    process.once("error", reject);
    process.once("close", (code) => code === 0 ? resolve() : reject(new Error("Unreadable object")));
  });
  let tail = Buffer.alloc(0);
  let unsafe = false;
  for await (const chunk of process.stdout) {
    const data = Buffer.concat([tail, chunk]);
    if (patterns.some((pattern) => data.includes(pattern))) unsafe = true;
    tail = overlap ? data.subarray(Math.max(0, data.length - overlap)) : Buffer.alloc(0);
  }
  await completion;
  return unsafe;
}
(async () => {
  if (unsafePath) { process.exitCode = 45; return; }
  if (!patterns.length) return;
  for (const [object, type] of objects) if (await check(object, type)) { process.exitCode = 45; return; }
})().catch(() => { process.exitCode = 46; });
`;

export type SourceCheckpoint =
  | { kind: "unchanged"; baseSha: string; headSha: string }
  | { kind: "bundle"; baseSha: string; headSha: string; bytes: Buffer; sha256: string };

type CaptureSourceCheckpointInput = {
  sandbox: Pick<SandboxHandle, "exec" | "execBuffered" | "repoPath" | "writeFile">;
  baseSha: string;
  signal?: AbortSignal;
  /** Exact current prompts/credentials to reject, including encoded variants. Values shorter than 8 characters are ignored. */
  sensitiveValues?: readonly string[];
  /** Verify removal of any staged copy before preserving the sandbox for recovery. */
  scopedCredential?: true;
};

/** Capture the checkout's base before the agent changes branches or commits. */
export async function readSourceBase(
  sandbox: Pick<SandboxHandle, "exec" | "execBuffered">,
  signal?: AbortSignal,
): Promise<string> {
  const { exitCode, stdout } = await runBufferedSandboxCommand(
    sandbox,
    "git",
    ["rev-parse", "--verify", "HEAD^{commit}"],
    { signal },
  );
  signal?.throwIfAborted();
  const sha = stdout.trim();
  if (exitCode !== 0 || !COMMIT_SHA.test(sha))
    throw new Error("Could not identify the source checkout's base commit.");
  return sha;
}

/**
 * Preserve committed and nonignored working-tree changes in one incremental
 * bundle. CLI homes and copied Wallie runner directories are reserved at any
 * depth, as are local environment/credential files. Root prompt.txt/auth.json
 * and the runner's codex/auth.json/data/opencode/auth.json are also reserved;
 * ordinary nested product files with those basenames remain valid source.
 * Existing reserved files in the base may remain unchanged or be deleted.
 * Reject additions/edits, including reverted intermediate commits, rather than
 * silently omitting work. Harness files themselves live outside this checkout.
 * Disabling hooks keeps capture from invoking repository-controlled scripts.
 */
export function captureSourceCheckpoint(
  input: CaptureSourceCheckpointInput,
): Promise<SourceCheckpoint> {
  return captureCheckpoint(input, { kind: "working-tree" });
}

/** Read a fixed commit from a live checkout while the agent still owns its index and worktree. */
export function captureCommittedSourceCheckpoint(
  input: CaptureSourceCheckpointInput & { headSha: string },
): Promise<SourceCheckpoint> {
  return captureCheckpoint(input, { kind: "committed", headSha: input.headSha });
}

async function captureCheckpoint(
  input: CaptureSourceCheckpointInput,
  mode: { kind: "committed"; headSha: string } | { kind: "working-tree" },
): Promise<SourceCheckpoint> {
  if (!COMMIT_SHA.test(input.baseSha))
    throw new SourceCaptureError("Invalid source base commit.", { kind: "input" });
  input.signal?.throwIfAborted();
  if (mode.kind === "committed") {
    if (!COMMIT_SHA.test(mode.headSha))
      throw new SourceCaptureError("Invalid source checkpoint commit.", { kind: "input" });
    if (mode.headSha === input.baseSha)
      return { kind: "unchanged", baseSha: input.baseSha, headSha: mode.headSha };
  }
  const directory = `/tmp/wallie-source-${randomUUID()}`;
  const bundle = `${directory}/source.bundle`;
  const candidates = `${directory}/paths`;
  const sensitiveFile = `${directory}/sensitive.json`;
  const sensitiveValues = input.sensitiveValues?.filter((value) => value.length >= 8) ?? [];
  const checkSensitive = (mode: "index" | "history") =>
    `node -e ${shellQuote(CHECK_SENSITIVE_OBJECTS)} ${shellQuote(sensitiveFile)} ${mode} 2>/dev/null`;
  const assertRawAttributes = (cachedOnly: boolean) =>
    `node -e ${shellQuote(`${RAW_SOURCE_ATTRIBUTES_ASSERTION}\ntry { assertRawSourceAttributes(undefined, ${cachedOnly}); } catch { process.exitCode=47; }`)} 2>/dev/null`;
  const worktreeSetup = [
    // Repository configuration must not let a cached stat or filesystem-monitor
    // answer hide source changes. Special index flags need an explicit failure
    // rather than clearing them and silently changing the agent's checkout.
    'git() { command git -c core.fsmonitor=false -c core.ignoreStat=false -c core.trustctime=true -c core.checkStat=default -c core.untrackedCache=false -c core.autocrlf=false -c core.eol=lf "$@"; }',
    `assert_raw_source_attributes() { ${assertRawAttributes(false)}; }`,
    "assert_plain_index() {",
    "  git ls-files -v -z | while IFS= read -r -d '' entry; do",
    '    case "$entry" in [a-z]*|S*) exit 41 ;; esac',
    "  done",
    "}",
    // Reinsert the same staged objects/modes to discard cached stat metadata.
    // A prior status under weak repo settings can otherwise cache a same-size
    // edit as clean, even after stronger settings and --really-refresh.
    "refresh_index() {",
    "  git ls-files --stage -z 2>/dev/null | git update-index -z --index-info >/dev/null 2>&1",
    // Refresh may return 1 for a real edit, which the capture below preserves.
    // Other failures cannot be treated as proof that the checkout is clean.
    '  git update-index --really-refresh >/dev/null 2>&1 || [ "$?" -eq 1 ]',
    "}",
    step("index-flags"),
    "assert_plain_index",
    step("attributes"),
    "assert_raw_source_attributes",
    step("index-refresh"),
    "refresh_index",
    // Inspect before staging, so a rejected reserved file does not modify the
    // index. Include both index and worktree changes, plus nonignored source.
    step("list-changes"),
    `git diff --name-only --no-renames -z > ${shellQuote(candidates)}`,
    `git ls-files --others --exclude-standard -z >> ${shellQuote(candidates)}`,
    "reject_runtime_paths() {",
    `  while IFS= read -r -d '' path; do`,
    '    if { [ -e "$path" ] || [ -L "$path" ]; } && reserved_runtime_path "$path"; then exit 48; fi',
    "  done",
    "}",
    step("reserved-paths"),
    `reject_runtime_paths < ${shellQuote(candidates)}`,
    "git diff --cached --name-only --no-renames -z | reject_runtime_paths",
    // No shell expansion, pathspec magic or newline splitting may expand this
    // explicit list into unrelated files. Deleted tracked paths are included.
    step("stage-changes"),
    `if [ -s ${shellQuote(candidates)} ]; then git --literal-pathspecs add --pathspec-from-file=${shellQuote(candidates)} --pathspec-file-nul 2>/dev/null; fi`,
    ...(sensitiveValues.length
      ? [
          step("runtime-values"),
          `git diff --cached --raw --no-abbrev --no-renames -z | ${checkSensitive("index")}`,
        ]
      : []),
    step("commit"),
    "if ! git diff --cached --quiet; then git -c core.hooksPath=/dev/null -c commit.gpgsign=false commit -qm 'Preserve Wallie stage source'; fi",
    // A superproject bundle cannot preserve dirty submodule worktrees.
    step("recheck-index-flags"),
    "assert_plain_index",
    step("recheck-attributes"),
    "assert_raw_source_attributes",
    step("recheck-index-refresh"),
    "refresh_index",
    step("recheck-status"),
    "if [ -n \"$(git status --porcelain --untracked-files=normal --ignore-submodules=none)\" ]; then echo 'Source checkout still contains uncommitted changes' >&2; exit 41; fi",
  ];
  const setup =
    mode.kind === "committed"
      ? [
          step("committed-base"),
          `head=${shellQuote(mode.headSha)}`,
          "objects=$(git rev-parse --git-path objects)",
          'objects=$(CDPATH= cd -- "$objects" && pwd -P)',
          "shallow=$(git rev-parse --git-path shallow)",
          // Borrow immutable objects but write the bundle's advertised ref in our
          // own Git directory. Agent commits can advance the checkout independently.
          `export GIT_DIR=${shellQuote(`${directory}/repository.git`)}`,
          "unset GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_WORK_TREE GIT_COMMON_DIR GIT_SHALLOW_FILE",
          "export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_DEFAULT_HASH=sha1",
          "git init --quiet --bare --template=",
          'printf \'%s\\n\' "$objects" > "$GIT_DIR/objects/info/alternates"',
          'if [ -f "$shallow" ]; then cp "$shallow" "$GIT_DIR/shallow"; fi',
          `git merge-base --is-ancestor ${shellQuote(input.baseSha)} "$head" || exit 41`,
          'git read-tree "$head"',
          step("attributes"),
          assertRawAttributes(true),
        ]
      : [
          ...worktreeSetup,
          step("read-head"),
          "head=$(git rev-parse --verify 'HEAD^{commit}')",
          `if [ "$head" = ${shellQuote(input.baseSha)} ]; then ${step("unchanged-verify")}; assert_plain_index; assert_raw_source_attributes; ${step("emit")}; printf 'UNCHANGED\\n%s\\n' "$head"; exit 0; fi`,
        ];
  const script = [
    "set -euo pipefail",
    step("setup"),
    // On failure, name only the fixed step that was running. Callers never
    // read any other script output from a failed capture.
    `trap ${shellQuote(`status=$?; rm -rf ${shellQuote(directory)}; if [ "$status" -ne 0 ]; then printf '\\n${STEP_MARKER}%s\\n' "$wallie_step" >&2; fi; exit "$status"`)} EXIT`,
    // Slash-delimited matching reserves a whole runtime directory, even when
    // copied below a source directory. No path is printed on rejection.
    "reserved_runtime_path() {",
    '  case "/$1/" in',
    "    */.wallie-runner*/*|*/wallie-codex-*/*|*/wallie-claude-code-*/*|*/wallie-cursor-*/*|*/wallie-opencode-*/*|*/.codex/*|*/.claude/*|*/.cursor/*|*/.config/opencode/*|*/.local/share/opencode/*|*/.git-credentials/*|*/.env/*|*/.env.local/*|*/.env.*.local/*) return 0 ;;",
    "  esac",
    '  case "$1" in prompt.txt|auth.json|codex/auth.json|data/opencode/auth.json) return 0 ;; esac',
    "  return 1",
    "}",
    ...setup,
    // A clean gitlink can still point to a commit available only in a local
    // submodule. Check each new commit, including reverted intermediate edits.
    step("history-paths"),
    `git rev-list "$head" ${shellQuote(`^${input.baseSha}`)} | while read -r commit; do`,
    `  git diff-tree --root --name-only --no-commit-id --no-renames --diff-filter=ACMRT -z -r -m "$commit" | while IFS= read -r -d '' path; do`,
    '    if reserved_runtime_path "$path"; then exit 48; fi',
    "  done",
    `  if git diff-tree --root --raw --no-commit-id --no-renames -r -m "$commit" | awk '$1 == ":160000" || $2 == "160000" { gitlink = 1 } END { exit !gitlink }'; then exit 44; fi`,
    "done",
    // Bundles contain LFS pointers, not their external payloads. Inspect every
    // new blob, including intermediate commits, without depending on git-lfs.
    step("history-lfs"),
    `git rev-list --objects --no-object-names "$head" ${shellQuote(`^${input.baseSha}`)} | git cat-file --batch-check='%(objectname) %(objecttype)' | while read -r object type; do`,
    `  if [ "$type" = blob ] && git cat-file blob "$object" | awk 'NR == 1 && ($0 == "version https://git-lfs.github.com/spec/v1" || $0 == "version https://hawser.github.com/spec/v1") { pointer = 1 } END { exit !pointer }'; then exit 43; fi`,
    "done",
    ...(sensitiveValues.length
      ? [
          step("history-runtime-values"),
          `git rev-list --objects --no-object-names "$head" ${shellQuote(`^${input.baseSha}`)} | git cat-file --batch-check='%(objectname) %(objecttype)' | ${checkSensitive("history")}`,
        ]
      : []),
    step("bundle"),
    `git update-ref ${shellQuote(SOURCE_CHECKPOINT_REF)} "$head"`,
    `git bundle create ${shellQuote(bundle)} ${shellQuote(SOURCE_CHECKPOINT_REF)} ${shellQuote(`^${input.baseSha}`)}`,
    step("bundle-size"),
    `size=$(wc -c < ${shellQuote(bundle)})`,
    `if [ "$size" -gt ${MAX_SOURCE_CHECKPOINT_BYTES} ]; then echo 'Source checkpoint exceeds 4 MiB' >&2; exit 42; fi`,
    ...(mode.kind === "working-tree"
      ? [
          step("final-head"),
          `if [ "$(git rev-parse --verify 'HEAD^{commit}')" != "$head" ]; then exit 41; fi`,
          step("final-index-flags"),
          "assert_plain_index",
          step("final-attributes"),
          "assert_raw_source_attributes",
          step("final-index-refresh"),
          "refresh_index",
          step("final-status"),
          'if [ -n "$(git status --porcelain --untracked-files=normal --ignore-submodules=none)" ]; then exit 41; fi',
        ]
      : []),
    step("emit"),
    'printf \'BUNDLE\\n%s\\n%s\\n\' "$head" "$size"',
    `base64 < ${shellQuote(bundle)}`,
  ].join("\n");
  let output: SandboxCommandResult;
  let code = -1;
  let stagedSensitiveFile = false;
  let pending: "directory" | "runtime-values" | "transport" = "directory";
  try {
    const { exitCode: mkdirCode } = await runBufferedSandboxCommand(
      input.sandbox,
      "mkdir",
      ["-m", "700", directory],
      { cwd: "/tmp", signal: input.signal },
    );
    if (mkdirCode !== 0)
      throw new SourceCaptureError(CAPTURE_FAILED, { kind: "directory", exitCode: mkdirCode });
    if (sensitiveValues.length) {
      pending = "runtime-values";
      stagedSensitiveFile = true;
      await input.sandbox.writeFile(sensitiveFile, JSON.stringify(sensitiveValues), {
        mode: 0o600,
      });
    }
    pending = "transport";
    // Never a login shell: on exit it runs ~/.bash_logout, whose stock Debian
    // version fails without a terminal (clear_console) and replaces the
    // script's own exit status. Startup files may also write to stdout.
    output = await runBufferedSandboxCommand(
      input.sandbox,
      "bash",
      ["--noprofile", "--norc", "-c", script],
      {
        cwd: input.sandbox.repoPath,
        env: { ...WALLIE_GIT_IDENTITY_ENV, GIT_NO_REPLACE_OBJECTS: "1", BASH_ENV: "/dev/null" },
        signal: input.signal,
      },
    );
    code = output.exitCode;
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof SourceCaptureError) throw error;
    // Provider write/transport errors may echo a payload. Do not retain them
    // as a cause or stack when handling the private runtime-material file;
    // only the code-defined class name identifies the failing call.
    throw new SourceCaptureError(CAPTURE_FAILED, {
      kind: pending,
      errorName: errorClassName(error),
    });
  } finally {
    // Also covers write/transport failures before the shell installs its trap.
    // Cleanup must still run if the execution signal has been aborted.
    if (input.scopedCredential && stagedSensitiveFile) {
      await verifyScopedCredentialCleanup(async (signal) => {
        const removal = await runBufferedSandboxCommand(
          input.sandbox,
          "rm",
          ["-rf", "--", directory],
          { cwd: "/tmp", signal },
        );
        if (removal.exitCode !== 0) throw new ScopedCredentialCleanupError();
      });
    } else if (mode.kind === "working-tree" || code !== 0) {
      await runBufferedSandboxCommand(input.sandbox, "rm", ["-rf", directory], {
        cwd: "/tmp",
        signal: AbortSignal.timeout(5_000),
      }).catch(() => undefined);
    }
  }
  input.signal?.throwIfAborted();
  if (code !== 0) {
    if (code === 43) throw new UnsupportedLfsCheckpointError();
    if (code === 44) throw new UnsupportedSubmoduleCheckpointError();
    if (code === 45) throw new UnsafeRuntimeCheckpointError();
    if (code === 47) throw new UnsupportedSourceTransformError();
    if (code === 48) throw new ReservedPathCheckpointError();
    throw new SourceCaptureError(
      code === 42 ? "Source checkpoint exceeds 4 MiB." : CAPTURE_FAILED,
      {
        kind: "script",
        step: failedCaptureStep(output.stderr),
        exitCode: code,
      },
    );
  }
  const invalidOutput = (message: string) => new SourceCaptureError(message, { kind: "output" });
  const [kind, headSha, size, ...encoded] = output.stdout.trim().split("\n");
  if (!COMMIT_SHA.test(headSha ?? ""))
    throw invalidOutput("Source checkpoint returned an invalid commit.");
  if (kind === "UNCHANGED" && headSha === input.baseSha)
    return { kind: "unchanged", baseSha: input.baseSha, headSha };
  const byteLength = Number(size);
  if (
    kind !== "BUNDLE" ||
    !Number.isSafeInteger(byteLength) ||
    byteLength < 1 ||
    byteLength > MAX_SOURCE_CHECKPOINT_BYTES
  ) {
    throw invalidOutput("Source checkpoint returned an invalid size.");
  }
  const bytes = Buffer.from(encoded.join(""), "base64");
  if (
    bytes.length !== byteLength ||
    !bytes.subarray(0, 32).toString("utf8").startsWith("# v2 git bundle\n")
  ) {
    throw invalidOutput("Source checkpoint returned invalid bundle contents.");
  }
  if (mode.kind === "committed") {
    const headerEnd = bytes.indexOf("\n\n");
    const header = bytes.subarray(0, headerEnd).toString("utf8").split("\n");
    if (
      headerEnd < 0 ||
      headerEnd > 65_536 ||
      headSha !== mode.headSha ||
      header.length !== 3 ||
      !header[1]?.startsWith(`-${input.baseSha} `) ||
      header[2] !== `${headSha} ${SOURCE_CHECKPOINT_REF}`
    ) {
      throw invalidOutput("Committed checkpoint could not be restored from its pinned base.");
    }
  }
  return {
    kind: "bundle",
    baseSha: input.baseSha,
    headSha,
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
