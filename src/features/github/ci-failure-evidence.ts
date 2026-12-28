import "server-only";

import { z } from "zod";

import { redactRunSensitiveText } from "@/lib/agent-runner/redact-sensitive-text";

/**
 * Trusted-side collection of failing-CI evidence for one exact head commit.
 *
 * Runs in the worker with a read-only installation credential; the sandbox
 * never sees the token. Everything GitHub returns (check names, titles,
 * summaries, annotations, logs, URLs) is untrusted text: it is bounded,
 * stripped of control characters and ANSI escapes, and redacted before it
 * is stored or rendered. Collection never throws for provider trouble: each
 * failed request records a fixed error code and the evidence degrades to
 * what was gathered, down to the failed-check names the observation already
 * carries.
 */

export const CI_EVIDENCE_LIMITS = {
  /** Failing checks described in detail; the rest are listed by name. */
  maxDetailedChecks: 8,
  /** Failing checks listed at all. */
  maxListedChecks: 50,
  maxTitleChars: 200,
  maxSummaryChars: 2_000,
  maxAnnotationsPerCheck: 20,
  maxAnnotationChars: 500,
  maxLogTailChars: 4_000,
  /** Total untrusted text across every check. */
  maxTotalChars: 24_000,
  /** Serialized evidence stays under the table's 96 KiB column cap. */
  maxEvidenceBytes: 80_000,
  maxUrlChars: 500,
  /** Bytes read from one job log before the read stops. */
  maxLogBytes: 8 * 1024 * 1024,
  maxJsonBytes: 2 * 1024 * 1024,
  maxCheckRunPages: 3,
  requestTimeoutMs: 10_000,
  collectionTimeoutMs: 45_000,
} as const;

export const TRUNCATION_MARKER = "[truncated]";
/** Ends the text of a job log whose real end lies past the read limit. */
export const LOG_END_MISSING_MARKER = "[log too long: its end was not read]";

export type CiFailedCheckRef = {
  kind: "check_run" | "status" | "workflow_run";
  name: string;
  conclusion: string | null;
};

export type CiEvidenceAnnotation = {
  path: string;
  startLine: number | null;
  level: string;
  title: string | null;
  message: string;
};

export type CiEvidenceCheck = {
  kind: CiFailedCheckRef["kind"];
  name: string;
  app: string | null;
  conclusion: string | null;
  detailsUrl: string | null;
  title: string | null;
  summary: string | null;
  annotations: CiEvidenceAnnotation[];
  logTail: string | null;
  truncated: boolean;
};

export type CiFailureEvidence = {
  version: 1;
  reason: "ci_failure";
  headSha: string;
  collectedAt: string;
  checks: CiEvidenceCheck[];
  /** Failing checks known by name only (beyond the detail cap). */
  omittedChecks: CiFailedCheckRef[];
  truncated: boolean;
  /** Fixed codes for requests that failed; never provider text. */
  errors: string[];
};

export type CiEvidenceErrorCode =
  | "github_rate_limited"
  | "github_access_denied"
  | "github_not_found"
  | "github_unavailable"
  | "github_invalid_response"
  | "github_request_aborted"
  | "github_redirect_rejected"
  | "github_actions_permission_missing"
  | "github_pagination_limit";

export class CiEvidenceError extends Error {
  constructor(readonly code: CiEvidenceErrorCode) {
    super("GitHub CI evidence could not be read.");
  }
}

const PASSING = new Set(["success", "neutral", "skipped"]);
const sha = z.string().regex(/^[a-f0-9]{40}$/);

const checkRunSchema = z.object({
  id: z.number().int().positive().safe(),
  name: z.string().min(1).max(1_000),
  head_sha: sha,
  status: z.string().max(100),
  conclusion: z.string().max(100).nullable(),
  details_url: z.string().max(4_000).nullish(),
  app: z.object({ slug: z.string().max(200) }).nullish(),
  output: z
    .object({
      title: z.string().nullish(),
      summary: z.string().nullish(),
      annotations_count: z.number().int().nonnegative().nullish(),
    })
    .nullish(),
});
const checkRunPageSchema = z.object({
  total_count: z.number().int().nonnegative().safe(),
  check_runs: z.array(z.unknown()),
});
const statusSchema = z.object({
  context: z.string().min(1).max(1_000),
  state: z.string().max(100),
  description: z.string().nullish(),
  target_url: z.string().max(4_000).nullish(),
});
const annotationSchema = z.object({
  path: z.string().max(4_000).nullish(),
  start_line: z.number().int().nullish(),
  annotation_level: z.string().max(100).nullish(),
  title: z.string().nullish(),
  message: z.string().nullish(),
});

// CSI and OSC escape sequences, then every remaining C0/C1 control except tab
// and newline. Order matters: escapes first so their parameters go with them.
const ANSI_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const ANSI_OTHER = /\u001b[@-Z\\-_]/g;
// C0/C1 controls (except tab and newline), soft hyphen, Arabic letter mark,
// Mongolian vowel separator, zero-width and directional marks, line and
// paragraph separators, bidi embeddings/overrides/isolates, invisible
// operators, deprecated format characters, and the byte order mark.
const CONTROL =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const ACTIONS_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /gm;

/** Strip ANSI and control characters, normalize newlines, and redact secrets. */
export function sanitizeCiText(value: string, secrets: readonly string[] = []): string {
  let text = value
    .replace(/\r\n?/g, "\n")
    .replace(ANSI_OSC, "")
    .replace(ANSI_CSI, "")
    .replace(ANSI_OTHER, "")
    .replace(CONTROL, "");
  for (const secret of secrets)
    if (secret.length >= 8) text = text.split(secret).join("[redacted]");
  return redactRunSensitiveText(text);
}

/** Sanitize a GitHub label (name, App, conclusion, path) onto one bounded line. */
export function sanitizeLabel(value: string, max: number, secrets: readonly string[] = []): string {
  return clipHead(sanitizeCiText(value, secrets).replace(/\s+/g, " ").trim(), max).text.replace(
    /\n/g,
    " ",
  );
}

/** Keep the head of a text within `max` characters, marking any cut. */
export function clipHead(value: string, max: number): { text: string; truncated: boolean } {
  if (value.length <= max) return { text: value, truncated: false };
  const keep = Math.max(max - TRUNCATION_MARKER.length - 1, 0);
  return { text: `${value.slice(0, keep)}\n${TRUNCATION_MARKER}`, truncated: true };
}

/** Keep the tail of a text within `max` characters, marking any cut. */
export function clipTail(value: string, max: number): { text: string; truncated: boolean } {
  if (value.length <= max) return { text: value, truncated: false };
  const keep = Math.max(max - TRUNCATION_MARKER.length - 1, 0);
  return { text: `${TRUNCATION_MARKER}\n${value.slice(value.length - keep)}`, truncated: true };
}

/**
 * A provider-supplied link kept for orientation only: an `https` origin and
 * path, never userinfo, query, or fragment (where CI providers put signed
 * tokens), redacted like any other untrusted text. Anything else is dropped.
 */
export function safeCiUrl(
  value: string | null | undefined,
  secrets: readonly string[] = [],
): string | null {
  if (!value || value.length > CI_EVIDENCE_LIMITS.maxUrlChars) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
  const kept = `${url.origin}${url.pathname}`;
  if (kept.length > CI_EVIDENCE_LIMITS.maxUrlChars || /\s/.test(kept)) return null;
  // The path can still carry a credential; the redaction helper and the
  // token itself decide, and a redacted path is no longer a usable link.
  return sanitizeCiText(kept, secrets) === kept ? kept : null;
}

const LOG_REDIRECT_HOSTS = [/\.githubusercontent\.com$/i, /\.blob\.core\.windows\.net$/i];

function allowedLogRedirect(location: string | null): URL | null {
  if (!location) return null;
  try {
    const url = new URL(location);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return LOG_REDIRECT_HOSTS.some((host) => host.test(url.hostname)) ? url : null;
  } catch {
    return null;
  }
}

type Fetch = typeof fetch;

/** The fixed code for a response GitHub refused or failed. */
export function errorCodeFromStatus(response: Response) {
  if (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" ||
        response.headers.has("retry-after")))
  ) {
    return "github_rate_limited";
  }
  if (response.status === 401 || response.status === 403) return "github_access_denied";
  return response.status === 404 ? "github_not_found" : "github_unavailable";
}

export function errorFromStatus(response: Response): CiEvidenceError {
  return new CiEvidenceError(errorCodeFromStatus(response));
}

/**
 * Read a body up to `maxBytes`, or refuse a longer one. With `keepTail`, keep only the
 * last `keepTail` bytes read; `endDropped` says the body went on past the limit.
 */
export async function readBounded(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
  keepTail?: number,
): Promise<{ text: string; truncated: boolean; headDropped: boolean; endDropped: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) throw new CiEvidenceError("github_invalid_response");
  const chunks: Uint8Array[] = [];
  let held = 0;
  let total = 0;
  let truncated = false;
  let headDropped = false;
  let endDropped = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      chunks.push(next.value);
      held += next.value.byteLength;
      if (keepTail !== undefined) {
        while (chunks.length > 1 && held - chunks[0].byteLength >= keepTail) {
          held -= chunks.shift()!.byteLength;
          truncated = true;
          headDropped = true;
        }
      }
      if (total > maxBytes) {
        if (keepTail === undefined) throw new CiEvidenceError("github_invalid_response");
        truncated = true;
        endDropped = true;
        void reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(held);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    text: new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(bytes),
    truncated,
    headDropped,
    endDropped,
  };
}

export async function collectCiFailureEvidence(input: {
  token: string;
  repositoryFullName: string;
  headSha: string;
  failedChecks: readonly CiFailedCheckRef[];
  installationPermissions: Record<string, string>;
  signal: AbortSignal;
  fetch?: Fetch;
  now?: () => Date;
}): Promise<CiFailureEvidence> {
  const doFetch = input.fetch ?? fetch;
  const limits = CI_EVIDENCE_LIMITS;
  const errors = new Set<string>();
  const secrets = [input.token];
  const sanitize = (value: string) => sanitizeCiText(value, secrets);
  const label = (value: string, max: number) => sanitizeLabel(value, max, secrets);
  const evidence: CiFailureEvidence = {
    version: 1,
    reason: "ci_failure",
    headSha: input.headSha,
    collectedAt: (input.now?.() ?? new Date()).toISOString(),
    checks: [],
    omittedChecks: [],
    truncated: false,
    errors: [],
  };
  const fallbackChecks = () =>
    input.failedChecks.slice(0, limits.maxListedChecks).map((check) => ({
      kind: check.kind,
      name: label(check.name, 200) || "unnamed check",
      conclusion: check.conclusion ? label(check.conclusion, 100) || null : null,
    }));

  const repository = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(input.repositoryFullName);
  if (
    !repository ||
    [repository[1], repository[2]].some((part) => part === "." || part === "..") ||
    !sha.safeParse(input.headSha).success
  ) {
    evidence.omittedChecks = fallbackChecks();
    evidence.errors = ["github_invalid_input"];
    return evidence;
  }
  const prefix = `https://api.github.com/repos/${encodeURIComponent(repository[1])}/${encodeURIComponent(repository[2])}`;
  const collection = AbortSignal.any([
    input.signal,
    AbortSignal.timeout(limits.collectionTimeoutMs),
  ]);
  let rateLimited = false;

  const call = async (
    url: string,
    headers: Record<string, string>,
  ): Promise<{ response: Response; signal: AbortSignal }> => {
    if (rateLimited) throw new CiEvidenceError("github_rate_limited");
    const signal = AbortSignal.any([collection, AbortSignal.timeout(limits.requestTimeoutMs)]);
    try {
      const response = await doFetch(url, { method: "GET", signal, redirect: "manual", headers });
      return { response, signal };
    } catch {
      throw new CiEvidenceError(signal.aborted ? "github_request_aborted" : "github_unavailable");
    }
  };
  const apiHeaders = {
    Authorization: `Bearer ${input.token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "Wallie",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const getJson = async (path: string): Promise<unknown> => {
    const { response, signal } = await call(`${prefix}/${path}`, apiHeaders);
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => undefined);
      const error = errorFromStatus(response);
      if (error.code === "github_rate_limited") rateLimited = true;
      throw error;
    }
    try {
      const { text } = await readBounded(response, signal, limits.maxJsonBytes);
      return JSON.parse(text) as unknown;
    } catch (error) {
      if (error instanceof CiEvidenceError) throw error;
      throw new CiEvidenceError(
        signal.aborted ? "github_request_aborted" : "github_invalid_response",
      );
    }
  };
  const record = (scope: string, error: unknown) => {
    errors.add(`${scope}:${error instanceof CiEvidenceError ? error.code : "github_unavailable"}`);
  };

  // Every failing check run on the exact head (latest run per name and App).
  type CheckRun = z.infer<typeof checkRunSchema>;
  const failingRuns: CheckRun[] = [];
  try {
    for (let page = 1; page <= limits.maxCheckRunPages; page++) {
      const body = checkRunPageSchema.safeParse(
        await getJson(
          `commits/${input.headSha}/check-runs?filter=latest&per_page=100&page=${page}`,
        ),
      );
      if (!body.success) throw new CiEvidenceError("github_invalid_response");
      for (const raw of body.data.check_runs) {
        const run = checkRunSchema.safeParse(raw);
        if (!run.success || run.data.head_sha !== input.headSha) continue;
        if (run.data.status === "completed" && !PASSING.has(run.data.conclusion ?? ""))
          failingRuns.push(run.data);
      }
      if (body.data.total_count <= page * 100) break;
      if (page === limits.maxCheckRunPages) errors.add("check_runs:github_pagination_limit");
    }
  } catch (error) {
    record("check_runs", error);
  }

  type Status = z.infer<typeof statusSchema>;
  const failingStatuses: Status[] = [];
  try {
    const body = z
      .array(z.unknown())
      .safeParse(await getJson(`commits/${input.headSha}/statuses?per_page=100`));
    if (!body.success) throw new CiEvidenceError("github_invalid_response");
    // Newest first: the first entry per context is its current state.
    const seen = new Set<string>();
    for (const raw of body.data) {
      const status = statusSchema.safeParse(raw);
      if (!status.success || seen.has(status.data.context)) continue;
      seen.add(status.data.context);
      if (status.data.state === "failure" || status.data.state === "error")
        failingStatuses.push(status.data);
    }
  } catch (error) {
    record("statuses", error);
  }

  let budget = limits.maxTotalChars;
  const spend = (value: string | null | undefined, max: number) => {
    if (!value) return { text: null, truncated: false };
    const clipped = clipHead(sanitize(value), Math.min(max, Math.max(budget, 0)));
    budget -= clipped.text.length;
    return { text: clipped.text || null, truncated: clipped.truncated };
  };
  const canReadActions = ["read", "write"].includes(input.installationPermissions.actions ?? "");

  const readAnnotations = async (run: CheckRun) => {
    if (!run.output?.annotations_count) return { annotations: [], truncated: false };
    const body = z
      .array(z.unknown())
      .safeParse(
        await getJson(`check-runs/${run.id}/annotations?per_page=${limits.maxAnnotationsPerCheck}`),
      );
    if (!body.success) throw new CiEvidenceError("github_invalid_response");
    const annotations: CiEvidenceAnnotation[] = [];
    let truncated = run.output.annotations_count > limits.maxAnnotationsPerCheck;
    for (const raw of body.data.slice(0, limits.maxAnnotationsPerCheck)) {
      const parsed = annotationSchema.safeParse(raw);
      if (!parsed.success || budget <= 0) {
        truncated ||= budget <= 0;
        continue;
      }
      const message = spend(parsed.data.message, limits.maxAnnotationChars);
      const title = spend(parsed.data.title, limits.maxTitleChars);
      truncated ||= message.truncated || title.truncated;
      annotations.push({
        path: label(parsed.data.path ?? "", 300),
        startLine: parsed.data.start_line ?? null,
        level: label(parsed.data.annotation_level ?? "notice", 40) || "notice",
        title: title.text,
        message: message.text ?? "",
      });
    }
    return { annotations, truncated };
  };

  const readLogTail = async (run: CheckRun) => {
    // An Actions check run's id is its job id.
    const first = await call(`${prefix}/actions/jobs/${run.id}/logs`, apiHeaders);
    void first.response.body?.cancel().catch(() => undefined);
    if (first.response.status !== 302) {
      const error = errorFromStatus(first.response);
      if (error.code === "github_rate_limited") rateLimited = true;
      throw error;
    }
    const target = allowedLogRedirect(first.response.headers.get("location"));
    if (!target) throw new CiEvidenceError("github_redirect_rejected");
    // The signed redirect URL is the credential; the token never leaves GitHub.
    const second = await call(target.toString(), { "User-Agent": "Wallie" });
    if (second.response.status !== 200) {
      void second.response.body?.cancel().catch(() => undefined);
      throw new CiEvidenceError(
        second.response.status === 404 ? "github_not_found" : "github_unavailable",
      );
    }
    const read = await readBounded(
      second.response,
      second.signal,
      limits.maxLogBytes,
      limits.maxLogTailChars * 8,
    );
    // The byte window can start inside a line, and so inside a secret whose
    // prefix the redaction patterns need: drop that partial first line.
    const text = read.headDropped ? read.text.slice(read.text.indexOf("\n") + 1) : read.text;
    const truncated = read.truncated;
    const lines = sanitize(text.replace(ACTIONS_TIMESTAMP, "")).trimEnd();
    const cleaned = read.endDropped ? `${lines}\n${LOG_END_MISSING_MARKER}` : lines;
    const tail = clipTail(cleaned, Math.min(limits.maxLogTailChars, Math.max(budget, 0)));
    budget -= tail.text.length;
    return { text: tail.text || null, truncated: truncated || tail.truncated };
  };

  const detailed: CiEvidenceCheck[] = [];
  for (const run of failingRuns) {
    if (detailed.length >= limits.maxDetailedChecks || budget <= 0 || collection.aborted) break;
    const title = spend(run.output?.title, limits.maxTitleChars);
    const summary = spend(run.output?.summary, limits.maxSummaryChars);
    let truncated = title.truncated || summary.truncated;
    let annotations: CiEvidenceAnnotation[] = [];
    try {
      const read = await readAnnotations(run);
      annotations = read.annotations;
      truncated ||= read.truncated;
    } catch (error) {
      record("annotations", error);
    }
    let logTail: string | null = null;
    const app = run.app?.slug ?? null;
    if (app === "github-actions") {
      if (!canReadActions) errors.add("job_logs:github_actions_permission_missing");
      else
        try {
          const tail = await readLogTail(run);
          logTail = tail.text;
          truncated ||= tail.truncated;
        } catch (error) {
          record("job_logs", error);
        }
    }
    detailed.push({
      kind: "check_run",
      name: label(run.name, 200) || "unnamed check",
      app: app ? label(app, 100) || null : null,
      conclusion: run.conclusion ? label(run.conclusion, 100) || null : null,
      detailsUrl: safeCiUrl(run.details_url, secrets),
      title: title.text,
      summary: summary.text,
      annotations,
      logTail,
      truncated,
    });
  }
  for (const status of failingStatuses) {
    if (detailed.length >= limits.maxDetailedChecks || budget <= 0) break;
    const summary = spend(status.description, limits.maxTitleChars);
    detailed.push({
      kind: "status",
      name: label(status.context, 200) || "unnamed status",
      app: null,
      conclusion: label(status.state, 100) || null,
      detailsUrl: safeCiUrl(status.target_url, secrets),
      title: null,
      summary: summary.text,
      annotations: [],
      logTail: null,
      truncated: summary.truncated,
    });
  }

  // Everything known to fail but not described in detail is listed by name,
  // including the observation's own list when GitHub could not be read.
  const described = new Set(detailed.map((check) => `${check.kind}:${check.name}`));
  const omitted = new Map<string, CiFailedCheckRef>();
  const remember = (ref: CiFailedCheckRef) => {
    const key = `${ref.kind}:${ref.name}`;
    if (!described.has(key) && !omitted.has(key)) omitted.set(key, ref);
  };
  for (const run of failingRuns)
    remember({
      kind: "check_run",
      name: label(run.name, 200) || "unnamed check",
      conclusion: run.conclusion ? label(run.conclusion, 100) || null : null,
    });
  for (const status of failingStatuses)
    remember({
      kind: "status",
      name: label(status.context, 200) || "unnamed status",
      conclusion: label(status.state, 100) || null,
    });
  for (const ref of fallbackChecks()) remember(ref);
  const omittedList = [...omitted.values()];
  evidence.checks = detailed;
  evidence.omittedChecks = omittedList.slice(0, limits.maxListedChecks);
  evidence.truncated =
    detailed.some((check) => check.truncated) ||
    omittedList.length > limits.maxListedChecks ||
    budget <= 0;
  evidence.errors = [...errors].sort();
  return fitEvidence(evidence);
}

const encodedLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Drop the bulkiest fields (log tails, then annotations, then summaries) until the evidence fits. */
export function fitEvidence(
  evidence: CiFailureEvidence,
  maxBytes: number = CI_EVIDENCE_LIMITS.maxEvidenceBytes,
): CiFailureEvidence {
  const steps: Array<(check: CiEvidenceCheck) => CiEvidenceCheck> = [
    (check) => (check.logTail ? { ...check, logTail: null, truncated: true } : check),
    (check) => (check.annotations.length ? { ...check, annotations: [], truncated: true } : check),
    (check) => (check.summary ? { ...check, summary: null, truncated: true } : check),
  ];
  let fitted = evidence;
  for (const step of steps) {
    if (encodedLength(fitted) <= maxBytes) return fitted;
    fitted = { ...fitted, truncated: true, checks: fitted.checks.map(step) };
  }
  return fitted;
}

/**
 * Plain markdown rendering of collected evidence. The result is untrusted
 * data (it embeds GitHub text) and only ever enters a prompt through
 * `untrustedPromptValue`.
 */
export function renderCiFailureEvidence(evidence: CiFailureEvidence, maxChars = 39_000): string {
  const lines: string[] = [`Failing CI on commit ${evidence.headSha}`, ""];
  for (const check of evidence.checks) {
    lines.push(
      `## ${check.kind === "status" ? "Status" : "Check"}: ${check.name}`,
      `Conclusion: ${check.conclusion ?? "unknown"}${check.app ? ` (app: ${check.app})` : ""}`,
    );
    if (check.detailsUrl) lines.push(`Details: ${check.detailsUrl}`);
    if (check.title) lines.push(`Title: ${check.title}`);
    if (check.summary) lines.push("", "Summary:", check.summary);
    if (check.annotations.length) {
      lines.push("", "Annotations:");
      for (const annotation of check.annotations)
        lines.push(
          `- ${annotation.level} ${annotation.path}${annotation.startLine ? `:${annotation.startLine}` : ""}` +
            `${annotation.title ? ` ${annotation.title}` : ""}: ${annotation.message}`,
        );
    }
    if (check.logTail)
      lines.push("", "Job log (tail):", "```text", check.logTail.replaceAll("```", "'''"), "```");
    if (check.truncated) lines.push(TRUNCATION_MARKER);
    lines.push("");
  }
  if (evidence.omittedChecks.length) {
    lines.push("## Other failing checks");
    for (const check of evidence.omittedChecks)
      lines.push(`- ${check.name} (${check.conclusion ?? "unknown"})`);
    lines.push("");
  }
  if (evidence.errors.length)
    lines.push(`Some CI details could not be read (${evidence.errors.join(", ")}).`);
  if (evidence.truncated)
    lines.push(`Some CI output was truncated to fit; ${TRUNCATION_MARKER} marks each cut.`);
  return clipHead(lines.join("\n").trim(), maxChars).text;
}
