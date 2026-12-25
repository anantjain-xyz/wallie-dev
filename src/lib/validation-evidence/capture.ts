import "server-only";

import { randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";

import {
  redactDelimitedBlocks,
  redactRunSensitiveText,
} from "@/lib/agent-runner/redact-sensitive-text";
import {
  AttemptHandoffError,
  handoffOutcome,
  handoffSignal,
  safeDiagnosticErrorName,
  untilAbort,
  VALIDATION_IO_MS,
  validationCommandRunwayMs,
  ValidationDiagnosticError,
  type AttemptTimings,
  type PhaseOutcome,
} from "@/lib/pipeline/attempt-handoff";
import { RUN_ENVIRONMENT_LOADER } from "@/lib/pipeline/run-environment";
import { RAW_SOURCE_ATTRIBUTES_ASSERTION } from "@/lib/pipeline/source-checkpoint";
import { redactSecrets } from "@/lib/sandbox/command";
import type { SandboxHandle } from "@/lib/sandbox/types";
import {
  type CapturedValidationEvidence,
  type CapturedVisualProof,
  type ValidationEvidenceAsset,
  type ValidationEvidenceRecord,
  type ValidationPlan,
} from "./contracts";
import { MAX_VISUAL_PROOF_BYTES, sanitizeVisualProofPng } from "./screenshot-png";

const SHA = /^[a-f0-9]{40}$/;
export const MAX_EVIDENCE_LOG_BYTES = 64 * 1024;
export const MAX_EVIDENCE_ASSET_BYTES = 1024 * 1024;
export const MAX_EVIDENCE_TOTAL_BYTES = 4 * 1024 * 1024;
/** Must match internal.record_session_visual_proofs, which rejects larger manifests. */
export const MAX_VISUAL_PROOFS = 10;
export const MAX_VISUAL_PROOF_TOTAL_BYTES = 10 * 1024 * 1024;
/** The smallest declarable timeout. Less runway than this cannot run any command. */
const MIN_COMMAND_RUNWAY_MS = 1_000;

/** A bounded, fixed-format probe: raw provider output is never persisted. */
const PROBE = String.raw`
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
${RAW_SOURCE_ATTRIBUTES_ASSERTION}
const gitConfig = ['-c','core.fsmonitor=false','-c','core.ignoreStat=false','-c','core.trustctime=true','-c','core.checkStat=default','-c','core.untrackedCache=false','-c','core.autocrlf=false','-c','core.eol=lf'];
function git(args) {
  const result = spawnSync('git', [...gitConfig,...args], { encoding:'utf8', maxBuffer:65536 });
  if (result.error || result.status !== 0) throw new Error('Git probe failed');
  return result.stdout.trim();
}
try {
  assertRawSourceAttributes(gitConfig);
  const commitSha = git(['rev-parse','--verify','HEAD^{commit}']);
  const treeSha = git(['rev-parse','--verify','HEAD^{tree}']);
  const tracked = spawnSync('git',[...gitConfig,'ls-files','-v','-z'],{encoding:'utf8',maxBuffer:4194304});
  if(tracked.error || tracked.status !== 0) throw new Error('Index probe failed');
  const hidden = tracked.stdout.split('\0').some(record => record && (/^[a-z]/.test(record) || record.startsWith('S ')));
  let actualTreeSha = null;
  if(!hidden) {
    // Hash the checkout with a fresh index. A status run under weak repository
    // settings may already have cached an edited file's stat as clean, making
    // even --really-refresh insufficient. Never mutate the agent's real index.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(),'wallie-validation-index-'));
    try {
      const env = {...process.env,GIT_INDEX_FILE:path.join(directory,'index')};
      for(const args of [['read-tree','HEAD'],['add','--all'],['write-tree']]) {
        const result = spawnSync('git',[...gitConfig,...args],{env,encoding:'utf8',maxBuffer:65536});
        if(result.error || result.status !== 0) throw new Error('Validation tree unavailable');
        if(args[0] === 'write-tree') actualTreeSha = result.stdout.trim();
      }
    } finally { fs.rmSync(directory,{recursive:true,force:true}); }
  }
  const clean = !hidden && actualTreeSha === treeSha && git(['status','--porcelain','--untracked-files=normal','--ignore-submodules=none']) === '';
  process.stdout.write(JSON.stringify({commitSha,treeSha,clean}));
} catch { process.exitCode=1; }
`;

/**
 * Commands receive a fresh report directory. Neither old sandbox reports nor
 * agent-produced event JSON can impersonate these execution receipts. The
 * wrapper caps all output before it crosses the provider API and rejects
 * symlinked paths and binary assets before reading report bytes.
 */
const RUN_COMMAND = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { TextDecoder } = require('node:util');
const command = JSON.parse(process.argv[1]);
const cancelPath = process.argv[2];
const limit = command.timeoutSeconds*1000;
const remaining = cancelPath ? Number(process.argv[3])-Date.now() : Infinity;
if(cancelPath && fs.existsSync(cancelPath)) process.exit(1);
// The declared timeout is a cap, never a reservation. A command that the
// validation runway stops first reports that separately from its own cap.
if(remaining<=0) {
  fs.writeSync(1,JSON.stringify({exitCode:null,error:true,timedOut:true,clipped:true,truncated:true,log:'',reports:[]}));
  process.exit(0);
}
const directory = fs.mkdtempSync('/tmp/wallie-validation-');
fs.chmodSync(directory,0o700);
let log = Buffer.alloc(0);
let truncated = false;
let timedOut = false;
let clipped = false;
let timer, cancellationPoll;
// Workspace secrets reach the command through a private file Wallie wrote
// after the agent stopped. Only its path is in this process's environment.
const runEnvironment = process.env.WALLIE_RUN_ENV_FILE;
const env = {...process.env,WALLIE_EVIDENCE_DIR:directory};
delete env.WALLIE_RUN_ENV_FILE;
const shell = ['--noprofile','--norc','-c',command.command];
const child = spawn('bash',runEnvironment
  ? ['--noprofile','--norc','-c',${JSON.stringify(RUN_ENVIRONMENT_LOADER)},'wallie-run-env',runEnvironment,'bash',...shell]
  : shell,{
  env, detached:true, stdio:['ignore','pipe','pipe']
});
const append = (chunk) => {
  if(truncated) return;
  const remaining = ${MAX_EVIDENCE_LOG_BYTES} - log.length;
  if(chunk.length > remaining) {
    truncated=true;
    log=Buffer.alloc(0);
    return;
  }
  log=Buffer.concat([log,chunk]);
};
child.stdout.on('data',append); child.stderr.on('data',append);
const kill = () => { try { process.kill(-child.pid,'SIGKILL'); } catch {} };
const timeOut = () => {timedOut=true;finish(null,true);};
for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{
  kill(); fs.rmSync(directory,{recursive:true,force:true}); process.exit(1);
});
// 'close' waits for inherited pipes, including pipes held by a descendant
// that started another process group. Settle the receipt at the deadline
// independently of that event, then release our readers and process handle.
timer=setTimeout(()=>{clipped=remaining<limit;timeOut();},Math.min(limit,remaining));
if(cancelPath) cancellationPoll=setInterval(()=>{
  if(fs.existsSync(cancelPath)) timeOut();
},50);
function report(spec) {
  const screenshot = spec.kind === 'screenshot';
  const max = screenshot ? ${MAX_VISUAL_PROOF_BYTES} : ${MAX_EVIDENCE_ASSET_BYTES};
  try {
    const parts=spec.path.split('/');
    if(parts.some(part => !part || part==='.' || part==='..') || path.isAbsolute(spec.path)) return null;
    let current=directory;
    for (const part of parts) {
      current=path.join(current,part);
      if(fs.lstatSync(current).isSymbolicLink()) return null;
    }
    const stat=fs.statSync(current);
    if(!stat.isFile() || stat.size > max) return null;
    const fd=fs.openSync(current,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try {
      const buffer=Buffer.alloc(stat.size+1);
      const count=fs.readSync(fd,buffer,0,buffer.length,0);
      if(count>max || count!==stat.size) return null;
      const bytes=buffer.subarray(0,count);
      if(screenshot) {
        if(bytes.length < 8 || bytes[0]!==137 || bytes[1]!==80 || bytes[2]!==78 || bytes[3]!==71
          || bytes[4]!==13 || bytes[5]!==10 || bytes[6]!==26 || bytes[7]!==10) return null;
        return bytes.toString('base64');
      }
      if(bytes.includes(0)) return null;
      new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      return bytes.toString('base64');
    } finally { fs.closeSync(fd); }
  } catch {return null;}
}
let settled=false;
function finish(code,error) {
  if(settled)return;settled=true;clearTimeout(timer);clearInterval(cancellationPoll);kill();
  child.stdout.destroy(); child.stderr.destroy(); child.unref();
  try {
    const reports=command.reports.map(spec=>({key:spec.key,bytes:timedOut ? null : report(spec)}));
    // Cancellation or log truncation may cut a credential in the middle.
    // Drop the buffered log before it crosses the sandbox boundary.
    process.stdout.write(JSON.stringify({exitCode:code,error:!!error||timedOut,timedOut,clipped,truncated:truncated||timedOut,log:truncated||timedOut ? '' : log.toString('base64'),reports}));
  } finally {
    fs.rmSync(directory,{recursive:true,force:true});
    if(cancelPath) fs.rmSync(cancelPath,{force:true});
  }
}
child.once('error',()=>finish(null,true));
child.once('close',(code)=>finish(code,false));
`;

type Identity = { commitSha: string; treeSha: string; clean: boolean };
type ValidationSandbox = Pick<SandboxHandle, "exec" | "repoPath">;

async function boundedNode(
  sandbox: ValidationSandbox,
  script: string,
  args: string[],
  parent?: AbortSignal,
  timeoutMs?: number,
  cancelGroup?: () => Promise<void>,
  env?: Record<string, string>,
) {
  using deadline = timeoutMs
    ? handoffSignal(Date.now() + timeoutMs, parent, new AttemptHandoffError("validation_timeout"))
    : undefined;
  const signal = deadline?.signal ?? parent;
  signal?.throwIfAborted();
  const stop = (process: Awaited<ReturnType<ValidationSandbox["exec"]>>) => {
    void Promise.resolve()
      .then(() => process.kill("SIGKILL"))
      .catch(() => undefined);
  };
  const launch = sandbox.exec("node", ["-e", script, ...args], {
    cwd: sandbox.repoPath,
    ...(env ? { env } : {}),
    signal: cancelGroup ? undefined : signal,
  });
  if (deadline) {
    void launch.then(
      (process) => {
        if (signal?.aborted) {
          if (!cancelGroup) stop(process);
          void process.exitCode.catch(() => undefined);
        }
      },
      () => undefined,
    );
  }
  let process: Awaited<typeof launch> | undefined;
  try {
    process = await untilAbort(() => launch, signal);
    const running = process;
    const [output, code] = await untilAbort(
      () => Promise.all([running.output(), running.exitCode]),
      signal,
    );
    deadline?.check();
    if (code !== 0) throw new Error("Validation evidence collection failed.");
    return output.stdout;
  } catch (error) {
    if (deadline && signal?.aborted) {
      if (cancelGroup)
        void Promise.resolve()
          .then(cancelGroup)
          .catch(() => undefined);
      else if (process) stop(process);
    }
    throw error;
  }
}

export async function readValidationIdentity(
  sandbox: ValidationSandbox,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<Identity> {
  const value = JSON.parse(
    await boundedNode(sandbox, PROBE, [], signal, timeoutMs, undefined, {
      GIT_NO_REPLACE_OBJECTS: "1",
    }),
  ) as Identity;
  if (!SHA.test(value.commitSha) || !SHA.test(value.treeSha) || typeof value.clean !== "boolean") {
    throw new Error("Validation source identity is unavailable.");
  }
  return value;
}

/*
 * Redaction runs synchronously in the worker on logs up to 64 KiB and reports up
 * to 1 MiB that a repository command wrote, so every pattern below must take
 * linear time on any text.
 */
function redactCredentialValues(value: string, secrets: readonly string[]): string {
  return redactDelimitedBlocks(
    redactSecrets(value, [...secrets]),
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
    /-----END [A-Z ]*PRIVATE KEY-----/g,
    "[REDACTED]",
  ).replace(
    /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{16,})\b/g,
    "[REDACTED]",
  );
}

/**
 * A whole run of `[\w-]` that contains a credential word. Every start inside a
 * run reaches the same end, so only its first word character is tried, and the
 * name never ends inside the run. Without these two limits a run of many such
 * words is matched from every start, at every word and to every end.
 */
const CREDENTIAL_NAME = String.raw`\b(?<!\w-*)(?=[\w-]*?(?:token|secret|password|api[_-]?key|credential))[\w-]*(?![\w-])`;
const CREDENTIAL_VALUE = new RegExp(
  String.raw`(\bauthorization\s*:\s*(?:bearer\s+)?|${CREDENTIAL_NAME}["']?\s*[:=]\s*)["']?[^\r\n,;]+`,
  "gi",
);

export function redactValidationText(value: string, secrets: readonly string[] = []): string {
  return redactCredentialValues(value, secrets).replace(CREDENTIAL_VALUE, "$1[REDACTED]");
}

/**
 * What a command printed or wrote to a report. Unlike a plan, which is refused
 * when redaction changes it, output also loses the credential shapes that the
 * run transcript hides. Known values go first, while they are still whole.
 */
export function redactValidationOutput(value: string, secrets: readonly string[]): string {
  return redactValidationText(
    redactRunSensitiveText(redactCredentialValues(value, secrets)),
    secrets,
  );
}

/** `${TOKEN:-}`, `${TOKEN:?}` and the like: the default or message is empty. */
const EMPTY_EXPANSION = /\$\{([A-Za-z_][A-Za-z0-9_]*):?[-=?+]\}/g;
const REFERENCE = String.raw`\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})`;
const REFERENCE_WORD = `(?:"${REFERENCE}"|'${REFERENCE}'|${REFERENCE})`;
const WORD_END = String.raw`(?=$|[\s;&|()<>])`;
const STARTS_WITH_WORD_END = new RegExp(`^${WORD_END}`);

const REFERENCE_HEADER = String.raw`(?:\bauthorization|${CREDENTIAL_NAME}["']?)\s*[:=]\s*(?:(?:basic|bearer|token)\s+)?${REFERENCE_WORD}`;

/** Each form of a credential whose whole value is one variable reference. */
const CREDENTIAL_REFERENCES = [
  // A quoted header.
  String.raw`(["'])${REFERENCE_HEADER}\1${WORD_END}`,
  // A header, URL, setting or line to its end.
  String.raw`${REFERENCE_HEADER}(?=[ \t]*(?:$|[\r\n]))`,
  // A user name without a password: the name itself is the reference.
  String.raw`\$${CREDENTIAL_NAME}:$`,
  // A shell word or a URL parameter.
  String.raw`${CREDENTIAL_NAME}\s*=\s*${REFERENCE_WORD}${WORD_END}`,
  // A JSON field, whether or not the shell quotes are interrupted around the reference.
  String.raw`${CREDENTIAL_NAME}["']\s*:\s*"(?:${REFERENCE}|'${REFERENCE}'|'"${REFERENCE}"')"(?=\s*[,}\]])`,
].map((source) => new RegExp(source, "gi"));
const ESCAPED_OR_QUOTED = /\\[\s\S]|'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"/g;

/**
 * Replaces each credential that is only a variable reference with `$`, which keeps
 * the text around it apart and is itself a value to the name before it, if any.
 * The end of a quoted text ends a value only when the shell word ends there too,
 * and not when a command substitution inside it may have quotes of its own.
 */
function withoutCredentialReferences(code: string): string {
  const text = CREDENTIAL_REFERENCES.reduce((rest, form) => rest.replace(form, "$$"), code);
  return text.replace(
    ESCAPED_OR_QUOTED,
    (match: string, single: string | undefined, double: string | undefined, offset: number) => {
      const content = single ?? double?.replace(/\\(["\\$`])/g, "$1");
      if (content === undefined) return match;
      const quote = match.charAt(0);
      const isWholeValue =
        STARTS_WITH_WORD_END.test(text.slice(offset + match.length)) &&
        !(double !== undefined && /\$\(|`/.test(double));
      // A dot after the text keeps a reference at its end from reading as a whole value.
      const literals = isWholeValue
        ? withoutCredentialReferences(content)
        : withoutCredentialReferences(`${content}.`).slice(0, -1);
      return quote + literals + quote;
    },
  );
}

/** Only variable references are exempt; output always uses full redaction. */
export function redactValidationCommand(value: string, secrets: readonly string[] = []): string {
  if (redactCredentialValues(value, secrets) !== value) return redactValidationText(value, secrets);
  const literals = withoutCredentialReferences(value.replace(EMPTY_EXPANSION, "$${$1}"));
  return redactValidationText(literals, secrets) === literals
    ? value
    : redactValidationText(value, secrets);
}

function safeText(bytes: Buffer, secrets: readonly string[]): Buffer | null {
  try {
    if (bytes.includes(0)) return null;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return Buffer.from(redactValidationOutput(text, secrets));
  } catch {
    return null;
  }
}

/** Independently execute configured validation after the agent has stopped. */
export async function captureValidationEvidence(
  input: {
    commitSha: string;
    plan: ValidationPlan;
    secrets?: readonly string[];
    /** Private workspace-secret environment file sourced before each command. */
    runEnvironmentPath?: string;
    signal?: AbortSignal;
  } & (
    | { sandbox: ValidationSandbox; handoff?: undefined }
    | {
        sandbox: ValidationSandbox & Pick<SandboxHandle, "writeFile">;
        handoff: { timings: AttemptTimings; expectedTreeSha?: string; deadlineMs: number };
      }
  ),
): Promise<CapturedValidationEvidence> {
  const { sandbox, signal, handoff } = input;
  const timings = handoff?.timings;
  const ioMs = timings ? VALIDATION_IO_MS : undefined;
  const secrets = input.secrets ?? [];
  if (!SHA.test(input.commitSha)) throw new Error("Invalid validation checkpoint.");
  const initial = await readValidationIdentity(sandbox, signal, ioMs);
  if (
    initial.commitSha !== input.commitSha ||
    !initial.clean ||
    (handoff?.expectedTreeSha && initial.treeSha !== handoff.expectedTreeSha)
  ) {
    throw new ValidationDiagnosticError("Validation checkpoint changed before execution.", {
      stage: "commands",
      failure: !initial.clean ? "checkpoint_dirty" : "checkpoint_changed",
    });
  }
  const result: CapturedValidationEvidence = {
    commitSha: input.commitSha,
    treeSha: initial.treeSha,
    records: [],
    assets: [],
    visualProofs: [],
  };
  const identities = JSON.stringify(
    input.plan.commands.map((command) => ({
      key: command.key,
      reports: command.reports.map((report) => report.key),
    })),
  );
  if (redactValidationText(identities, secrets) !== identities) {
    throw new ValidationDiagnosticError("Validation identities contain sensitive material.", {
      stage: "commands",
      failure: "sensitive_material",
    });
  }
  let totalBytes = 0;
  let visualProofBytes = 0;
  const addVisualProof = (proof: Omit<CapturedVisualProof, "id">): boolean => {
    if (
      result.visualProofs.length >= MAX_VISUAL_PROOFS ||
      visualProofBytes + proof.bytes.length > MAX_VISUAL_PROOF_TOTAL_BYTES
    )
      return false;
    visualProofBytes += proof.bytes.length;
    result.visualProofs.push({ ...proof, id: randomUUID() });
    return true;
  };
  const addAsset = (asset: Omit<ValidationEvidenceAsset, "id">): boolean => {
    if (
      asset.bytes.length > MAX_EVIDENCE_ASSET_BYTES ||
      totalBytes + asset.bytes.length > MAX_EVIDENCE_TOTAL_BYTES
    )
      return false;
    totalBytes += asset.bytes.length;
    result.assets.push({ ...asset, id: randomUUID() });
    return true;
  };
  for (const [index, command] of input.plan.commands.entries()) {
    signal?.throwIfAborted();
    const childMs = command.timeoutSeconds * 1000;
    await timings?.("command", index + 1, { budgetMs: childMs }, signal);
    let outcome: PhaseOutcome = "failed";
    const startedAt = new Date().toISOString();
    const record: ValidationEvidenceRecord = {
      key: command.key,
      command: redactValidationCommand(command.command, secrets).slice(0, 4096),
      provenance: "harness",
      status: "error",
      exitCode: null,
      startedAt,
      completedAt: startedAt,
      commitSha: null,
      treeSha: null,
      finalCommitSha: null,
      finalTreeSha: null,
      reportKeys: command.reports
        .filter((report) => report.required && report.kind !== "screenshot")
        .map((report) => `${command.key}/${report.key}`),
      missingRequiredReports: [],
    };
    result.records.push(record);
    try {
      const before = await readValidationIdentity(sandbox, signal, ioMs);
      record.commitSha = before.commitSha;
      record.treeSha = before.treeSha;
      if (
        !before.clean ||
        before.commitSha !== input.commitSha ||
        before.treeSha !== initial.treeSha
      ) {
        record.status = "stale";
        break;
      }
      // Declared timeouts are caps, so the plan is never rejected for their sum.
      // Each command instead runs only while the validation window still has
      // room for it and for the harness probes that must follow it.
      const launchedAt = Date.now();
      const runwayMs = input.handoff
        ? validationCommandRunwayMs(input.handoff.deadlineMs, launchedAt)
        : Infinity;
      if (runwayMs < MIN_COMMAND_RUNWAY_MS) throw new AttemptHandoffError("insufficient_runway");
      const boundMs = Math.min(childMs, runwayMs);
      const cancellation = input.handoff && {
        path: `/tmp/wallie-validation-cancel-${randomUUID()}`,
        sandbox: input.sandbox,
        cutoffMs: launchedAt + runwayMs,
      };
      const raw = JSON.parse(
        await boundedNode(
          sandbox,
          RUN_COMMAND,
          [
            JSON.stringify(command),
            ...(cancellation ? [cancellation.path, String(cancellation.cutoffMs)] : []),
          ],
          signal,
          ioMs ? boundMs + ioMs : undefined,
          cancellation
            ? () => cancellation.sandbox.writeFile(cancellation.path, "", { mode: 0o600 })
            : undefined,
          input.runEnvironmentPath ? { WALLIE_RUN_ENV_FILE: input.runEnvironmentPath } : undefined,
        ),
      ) as {
        exitCode: number | null;
        error: boolean;
        timedOut?: boolean;
        clipped?: boolean;
        truncated: boolean;
        log: string;
        reports: Array<{ key: string; bytes: string | null }>;
      };
      if (timings && raw.timedOut) {
        throw new AttemptHandoffError(
          raw.clipped ? "insufficient_runway" : "validation_timeout",
          raw.clipped
            ? undefined
            : {
                stage: "commands",
                failure: "command_timeout",
                path: `commands.${index}.timeoutSeconds`,
              },
        );
      }
      record.exitCode = Number.isSafeInteger(raw.exitCode) ? raw.exitCode : null;
      // A truncation boundary could split a secret. Discard the entire log
      // rather than persist a credential prefix that cannot be recognized.
      // Logs are optional diagnostics; oversized output still preserves the
      // command's observed exit status, cleanliness check, and declared reports.
      const log = raw.truncated ? null : safeText(Buffer.from(raw.log, "base64"), secrets);
      if (log)
        addAsset({
          key: `${command.key}/log`,
          kind: "log",
          required: false,
          bytes: log,
          contentType: "text/plain",
        });
      for (const report of command.reports) {
        const bytes = raw.reports.find((candidate) => candidate.key === report.key)?.bytes;
        const key = `${command.key}/${report.key}`;
        if (report.kind === "screenshot") {
          const proof =
            bytes === null || bytes === undefined
              ? null
              : sanitizeVisualProofPng(Buffer.from(bytes, "base64"));
          const accepted =
            proof !== null &&
            addVisualProof({
              commandKey: command.key,
              key,
              label: report.key.slice(0, 200),
              required: report.required,
              bytes: proof.bytes,
              width: proof.width,
              height: proof.height,
            });
          if (!accepted && report.required) record.missingRequiredReports.push(key);
          continue;
        }
        const text =
          bytes === null || bytes === undefined
            ? null
            : safeText(Buffer.from(bytes, "base64"), secrets);
        const accepted =
          text !== null &&
          addAsset({
            key,
            kind: report.kind,
            required: report.required,
            bytes: text,
            contentType: "text/plain",
          });
        if (!accepted && report.required) record.missingRequiredReports.push(key);
      }
      const after = await readValidationIdentity(sandbox, signal, ioMs);
      record.finalCommitSha = after.commitSha;
      record.finalTreeSha = after.treeSha;
      record.status =
        !after.clean || after.commitSha !== input.commitSha || after.treeSha !== initial.treeSha
          ? "stale"
          : raw.error || record.exitCode === null
            ? "error"
            : record.exitCode !== 0 || record.missingRequiredReports.length
              ? "failed"
              : "passed";
      if (record.status === "passed") outcome = "completed";
    } catch (error) {
      if (timings) {
        outcome = handoffOutcome(signal?.aborted ? signal.reason : error, signal?.aborted);
        signal?.throwIfAborted();
        if (error instanceof AttemptHandoffError) throw error;
        const errorName = safeDiagnosticErrorName(error);
        throw new AttemptHandoffError("validation_incomplete", {
          stage: "commands",
          failure: "command_harness_error",
          ...(errorName ? { errorName } : {}),
        });
      }
      signal?.throwIfAborted();
      record.status = "error";
    } finally {
      record.completedAt = new Date().toISOString();
      if (timings) {
        await timings(
          "command",
          index + 1,
          { outcome },
          signal?.aborted ? undefined : signal,
        ).catch((error: unknown) => {
          if (!signal?.aborted) throw error;
        });
      }
    }
  }
  // A later command may mutate files after an earlier command passed. Keep all
  // those receipts for diagnosis, but never leave the earlier receipt passing.
  let final: Identity | null = null;
  try {
    final = await readValidationIdentity(sandbox, signal, ioMs);
  } catch (error) {
    signal?.throwIfAborted();
    if (timings && error instanceof AttemptHandoffError) throw error;
  }
  if (
    !final ||
    !final.clean ||
    final.commitSha !== input.commitSha ||
    final.treeSha !== initial.treeSha
  ) {
    for (const record of result.records) {
      record.status = "stale";
      record.finalCommitSha = final?.commitSha ?? null;
      record.finalTreeSha = final?.treeSha ?? null;
    }
  }
  return result;
}
