import {
  ARTIFACT_ID_PARAM,
  ARTIFACT_STAGE_PARAM,
  workspaceRunDetailPath,
  workspaceSessionDetailPath,
} from "@/lib/routes";
import type { Json } from "@/lib/supabase/database.types";

export const CHECKPOINT_SUMMARY_START = "<!-- wallie:checkpoint-summary:start -->";
export const CHECKPOINT_SUMMARY_END = "<!-- wallie:checkpoint-summary:end -->";
export const MAX_MANAGED_PR_BODY_BYTES = 60 * 1024;

/** GitHub and `creationSchema` both cap the pull request body at this many UTF-16 units. */
export const MAX_CANONICAL_PR_BODY_LENGTH = 65_536;

const SEPARATOR = "\n\n---\n\n";
const TRUNCATION_NOTICE = "\n\n[Output truncated to fit GitHub's pull request description limit.]";
const VIEW_IN_WALLIE_SUFFIX = " (view in Wallie)";
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;
const MAX_STAGE_OUTPUT_CHARS = 32 * 1024;

export type VisualProofLink = {
  id: string;
  label: string;
  evidenceKey: string;
  widthPx: number;
  heightPx: number;
  sha256: string;
};

export type BrowserProofLink = {
  id: string;
  kind: "screenshot" | "video";
  label: string;
};

export type ValidationSummary = {
  key: string;
  status: string;
  exitCode: number | null;
};

export type CanonicalPrBodyInput = {
  appOrigin: string;
  workspaceSlug: string;
  sessionNumber: number;
  sessionTitle: string;
  artifactId: string | null;
  stageSlug: string | null;
  stageName: string | null;
  runId: string;
  commitSha: string;
  stageOutput?: string | null;
  validation: ValidationSummary[];
  visualProofs: VisualProofLink[];
  browserProofs: BrowserProofLink[];
};

function oneLine(value: string, max = 200): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function escapeLinkText(value: string): string {
  return oneLine(value).replace(/[[\]]/g, "\\$&");
}

function shortSha(value: string): string {
  return value.slice(0, 7);
}

function sessionUrl(input: CanonicalPrBodyInput) {
  return `${input.appOrigin}${workspaceSessionDetailPath(input.workspaceSlug, input.sessionNumber, {
    ...(input.artifactId ? { [ARTIFACT_ID_PARAM]: input.artifactId } : {}),
    ...(input.stageSlug ? { [ARTIFACT_STAGE_PARAM]: input.stageSlug } : {}),
  })}`;
}

function runUrl(input: CanonicalPrBodyInput) {
  return `${input.appOrigin}${workspaceRunDetailPath(input.workspaceSlug, input.runId)}`;
}

function proofUrl(input: CanonicalPrBodyInput, anchor: string) {
  return `${sessionUrl(input)}#${anchor}`;
}

function renderVisualProofs(input: CanonicalPrBodyInput): string[] {
  const lines: string[] = [];
  for (const proof of input.visualProofs) {
    lines.push(
      `- **[${escapeLinkText(proof.label)}](${proofUrl(input, `visual-proof-${proof.id}`)})** · \`${oneLine(proof.evidenceKey)}\` · \`${proof.widthPx}×${proof.heightPx}\` · PNG (\`sha256: ${shortSha(proof.sha256)}\`)`,
    );
  }
  for (const proof of input.browserProofs) {
    const anchor =
      proof.kind === "screenshot"
        ? `browser-screenshot-${proof.id}`
        : `browser-recording-${proof.id}-0`;
    lines.push(
      `- **[${escapeLinkText(proof.label)}](${proofUrl(input, anchor)})** · \`${proof.kind}\` · trusted isolated browser capture`,
    );
  }
  return lines.length ? lines : ["_No visual proofs recorded for this checkpoint._"];
}

function renderValidation(input: CanonicalPrBodyInput): string[] {
  if (!input.validation.length) return ["_No validation commands recorded for this checkpoint._"];
  return [
    "| Command | Status | Exit |",
    "| --- | --- | --- |",
    ...input.validation.map(
      (record) =>
        `| \`${oneLine(record.key)}\` | ${oneLine(record.status, 32)} | ${
          record.exitCode === null ? "—" : record.exitCode
        } |`,
    ),
  ];
}

const MARKER_PATTERN = /<!--\s*wallie:checkpoint-summary:(?:start|end)\s*-->/gi;

/** Interpolated text must never forge a marker that a later merge would trust. */
function withoutMarkers(value: string): string {
  return value.replace(MARKER_PATTERN, "<!-- wallie:checkpoint-summary -->");
}

function renderManagedBody(input: CanonicalPrBodyInput, stageOutput: string | null): string {
  return [
    CHECKPOINT_SUMMARY_START,
    withoutMarkers(renderManagedContent(input, stageOutput)),
    CHECKPOINT_SUMMARY_END,
  ].join("\n");
}

function renderManagedContent(input: CanonicalPrBodyInput, stageOutput: string | null): string {
  return [
    "## Wallie Review",
    "",
    `- **Session:** [#${input.sessionNumber} ${escapeLinkText(input.sessionTitle)}](${sessionUrl(input)})`,
    `- **Run:** [\`${input.runId}\`](${runUrl(input)})`,
    `- **Accepted commit:** \`${shortSha(input.commitSha)}\``,
    ...(input.stageName ? [`- **Stage:** ${escapeLinkText(input.stageName)}`] : []),
    ...(stageOutput ? ["", "### Stage Output", "", stageOutput] : []),
    "",
    "### Visual Proofs",
    "",
    ...renderVisualProofs(input),
    "",
    "### Validation",
    "",
    ...renderValidation(input),
    "",
  ].join("\n");
}

/** CommonMark HTML blocks of types 1-5 run until their terminator, not a blank line. */
const HTML_BLOCKS: ReadonlyArray<{ start: RegExp; end: (match: RegExpExecArray) => string }> = [
  {
    start: /^ {0,3}<(pre|script|style|textarea)(?=[\s>]|$)/i,
    end: (match) => `</${match[1]!.toLowerCase()}>`,
  },
  { start: /^ {0,3}<!--/, end: () => "-->" },
  { start: /^ {0,3}<\?/, end: () => "?>" },
  { start: /^ {0,3}<!\[CDATA\[/, end: () => "]]>" },
  { start: /^ {0,3}<![A-Za-z]/, end: () => ">" },
];

/**
 * Close Markdown and HTML structures left open by agent output or by a cut,
 * so sections rendered after it are never swallowed into a code block, a raw
 * HTML block, or a collapsed `<details>` element.
 */
export function closeOpenMarkdown(markdown: string): string {
  let fence: { character: string; length: number; indent: string } | null = null;
  let htmlEnd: string | null = null;
  let openDetails = 0;
  for (const line of markdown.split("\n")) {
    if (fence) {
      const escaped = fence.character === "`" ? "`" : "~";
      if (new RegExp(`^\\s{0,3}${escaped}{${fence.length},}\\s*$`).test(line)) fence = null;
      continue;
    }
    let rest = line;
    if (htmlEnd) {
      const close = rest.toLowerCase().indexOf(htmlEnd);
      if (close === -1) continue;
      rest = rest.slice(close + htmlEnd.length);
      htmlEnd = null;
    } else {
      // A backtick fence's info string cannot contain a backtick; such a
      // line is inline code, and treating it as a fence would add an opener.
      const opening = /^( {0,3})(?:(`{3,})[^`]*|(~{3,}).*)$/.exec(line);
      if (opening) {
        const run = opening[2] ?? opening[3]!;
        fence = { character: run[0]!, length: run.length, indent: opening[1]! };
        continue;
      }
      for (const block of HTML_BLOCKS) {
        const match = block.start.exec(line);
        if (!match) continue;
        const end = block.end(match);
        const close = line.toLowerCase().indexOf(end, match[0].length);
        if (close === -1) htmlEnd = end;
        else rest = line.slice(close + end.length);
        break;
      }
      if (htmlEnd) continue;
    }
    const withoutCode = rest.replace(/(`+)[\s\S]*?\1/g, "");
    openDetails += (withoutCode.match(/<details(?=[\s>])/gi) ?? []).length;
    openDetails = Math.max(0, openDetails - (withoutCode.match(/<\/details\s*>/gi) ?? []).length);
  }
  let closed = markdown;
  // Reuse the opener's indent so a fence inside a list item closes in place.
  if (fence) closed += `\n${fence.indent}${fence.character.repeat(fence.length)}`;
  else if (htmlEnd) closed += `\n${htmlEnd}`;
  if (openDetails) closed += `\n\n${"</details>\n".repeat(openDetails).trimEnd()}`;
  return closed;
}

/**
 * Render the managed block within `maxLength` UTF-16 units (GitHub's unit) and
 * the managed byte budget. Stage output shrinks first and is then dropped, so
 * the review links, proofs, and validation table always survive. Returns null
 * only when even the block without stage output cannot fit.
 */
function renderFittedManagedBody(input: CanonicalPrBodyInput, maxLength: number): string | null {
  const fits = (body: string) =>
    body.length <= maxLength && Buffer.byteLength(body) <= MAX_MANAGED_PR_BODY_BYTES;
  const stageOutput = input.stageOutput?.trim() ?? "";
  let budget = Math.min(stageOutput.length, MAX_STAGE_OUTPUT_CHARS);
  while (budget > 0) {
    const clipped =
      budget >= stageOutput.length
        ? closeOpenMarkdown(stageOutput)
        : `${closeOpenMarkdown(safeTruncate(stageOutput, budget))}\n\n[Stage output truncated to fit the pull request description.]`;
    const body = renderManagedBody(input, clipped.trim() ? clipped : null);
    if (fits(body)) return body;
    budget = budget < 256 ? 0 : Math.floor(budget * 0.75);
  }
  const minimal = renderManagedBody(input, null);
  return fits(minimal) ? minimal : null;
}

/** Deterministic, marker-delimited GitHub PR description block. */
export function renderCanonicalPrBody(input: CanonicalPrBodyInput): string {
  return (
    renderFittedManagedBody(input, MAX_CANONICAL_PR_BODY_LENGTH) ?? renderManagedBody(input, null)
  );
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const LEGACY_FOOTER = `Wallie session ${UUID}\\r?\\n\\r?\\nAccepted checkpoint: ${UUID}`;
/** Bodies written by Wallie before the managed block: the bare stub, or stage output above it. */
const LEGACY_WALLIE_BODY = new RegExp(
  `^(?:${LEGACY_FOOTER}|[\\s\\S]*\\r?\\n\\r?\\n---\\r?\\n\\r?\\n${LEGACY_FOOTER})$`,
);

/** The text kept around the managed block: never shortened or dropped. */
function preservedSlots(existingBody: string | null): { before: string; after: string } {
  const existing = existingBody ?? "";
  // Pair the first end marker that follows a start marker with the nearest
  // start before it. Stray or reordered markers in human text are left alone,
  // and a block appended after them is found again on the next update.
  const first = existing.indexOf(CHECKPOINT_SUMMARY_START);
  const end =
    first === -1
      ? -1
      : existing.indexOf(CHECKPOINT_SUMMARY_END, first + CHECKPOINT_SUMMARY_START.length);
  if (end !== -1) {
    const start = existing.lastIndexOf(
      CHECKPOINT_SUMMARY_START,
      end - CHECKPOINT_SUMMARY_START.length,
    );
    return {
      before: existing.slice(0, start),
      after: existing.slice(end + CHECKPOINT_SUMMARY_END.length),
    };
  }
  // Wallie's own earlier descriptions are replaced, not treated as human text.
  if (!existing.trim() || LEGACY_WALLIE_BODY.test(existing.trim()))
    return { before: "", after: "" };
  return { before: `${existing.replace(/\s+$/, "")}\n\n`, after: "\n" };
}

/** Replace only the managed block, preserving human-authored text outside it. */
export function mergeManagedPrBody(existingBody: string | null, managedSection: string): string {
  const { before, after } = preservedSlots(existingBody);
  return `${before}${managedSection}${after}`;
}

/**
 * Merge a managed block rendered to the room left by the preserved text, so
 * the result never exceeds GitHub's limit. Returns null when the preserved
 * text leaves no room for even the minimal block; human text is never cut.
 */
export function fitManagedPrBody(
  existingBody: string | null,
  input: CanonicalPrBodyInput,
): string | null {
  const { before, after } = preservedSlots(existingBody);
  const room = MAX_CANONICAL_PR_BODY_LENGTH - before.length - after.length;
  const managed = room > 0 ? renderFittedManagedBody(input, room) : null;
  return managed === null ? null : `${before}${managed}${after}`;
}

function evidenceDestination(destination: string): boolean {
  return /^wallie-evidence:/i.test(destination);
}

function rewritePlainText(text: string): string {
  return text
    .replace(
      /!\[([^\]]*)\]\(\s*<?([^\s)>]*?)>?\s*(?:"[^"]*"|'[^']*')?\s*\)/g,
      (match, label: string, destination: string) =>
        evidenceDestination(destination)
          ? `${label.trim() || "Evidence"}${VIEW_IN_WALLIE_SUFFIX}`
          : match,
    )
    .replace(
      /\[([^\]]*)\]\(\s*<?([^\s)>]*?)>?\s*(?:"[^"]*"|'[^']*')?\s*\)/g,
      (match, label: string, destination: string) =>
        evidenceDestination(destination)
          ? `${label.trim() || "Evidence"}${VIEW_IN_WALLIE_SUFFIX}`
          : match,
    );
}

/** Copy inline code spans verbatim so rewrites never touch code examples. */
function rewriteLine(line: string): string {
  let output = "";
  let index = 0;
  while (index < line.length) {
    if (line[index] !== "`") {
      let next = line.indexOf("`", index);
      if (next === -1) next = line.length;
      output += rewritePlainText(line.slice(index, next));
      index = next;
      continue;
    }
    let run = 0;
    while (index + run < line.length && line[index + run] === "`") run++;
    const close = findClosingRun(line, index + run, run);
    if (close === -1) {
      output += line.slice(index, index + run);
      index += run;
      continue;
    }
    output += line.slice(index, close + run);
    index = close + run;
  }
  return output;
}

function findClosingRun(line: string, from: number, length: number): number {
  let index = from;
  while (index < line.length) {
    if (line[index] !== "`") {
      index++;
      continue;
    }
    let run = 0;
    while (index + run < line.length && line[index + run] === "`") run++;
    if (run === length) return index;
    index += run;
  }
  return -1;
}

/** Replace Wallie-internal evidence links/images outside fenced blocks and inline code. */
export function neutralizeEvidenceLinks(markdown: string): string {
  const lines = markdown.split("\n");
  const output: string[] = [];
  let fence: { character: string; length: number } | null = null;
  for (const line of lines) {
    if (fence) {
      output.push(line);
      const escaped = fence.character === "`" ? "`" : "~";
      const closing = new RegExp(`^\\s{0,3}${escaped}{${fence.length},}\\s*$`);
      if (closing.test(line)) fence = null;
      continue;
    }
    const opening = FENCE_OPEN.exec(line);
    if (opening) {
      fence = { character: opening[1][0], length: opening[1].length };
      output.push(line);
      continue;
    }
    output.push(rewriteLine(line));
  }
  return output.join("\n");
}

function safeTruncate(text: string, budget: number): string {
  if (text.length <= budget) return text;
  let cut = budget;
  // Prefer a nearby line boundary, but never abandon more than a small window.
  const newline = text.lastIndexOf("\n", cut - 1);
  if (newline >= Math.max(0, cut - 200)) cut = newline;
  // A high surrogate at the cut has lost its low surrogate; drop it too.
  const last = text.charCodeAt(cut - 1);
  if (cut > 0 && last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return text.slice(0, cut).trimEnd();
}

/**
 * Build a canonical pull request body from the accepted checkpoint's stage output.
 *
 * Test-only: production renders PR bodies with `renderCanonicalPrBody` (see
 * canonical-pr-publisher.ts). Do not call this from new code (audit A8).
 *
 * The artifact is bound to `checkpoint_run_id` by the caller, so this stays
 * stage-agnostic. Output is sanitized of Wallie-internal evidence links and kept
 * within GitHub's body limit while the session/checkpoint footer stays verbatim.
 */
export function buildCanonicalPullRequestBody(input: {
  sessionId: string;
  checkpointRunId: string;
  artifactJson: Json | null | undefined;
}): string {
  const footer = `Wallie session ${input.sessionId}\n\nAccepted checkpoint: ${input.checkpointRunId}`;
  const raw = typeof input.artifactJson === "string" ? input.artifactJson.trim() : "";
  const output = raw ? neutralizeEvidenceLinks(raw) : "";
  if (!output) return footer;
  const body = `${closeOpenMarkdown(output)}${SEPARATOR}${footer}`;
  if (body.length <= MAX_CANONICAL_PR_BODY_LENGTH) return body;
  let budget =
    MAX_CANONICAL_PR_BODY_LENGTH - SEPARATOR.length - footer.length - TRUNCATION_NOTICE.length;
  for (;;) {
    // Closers count against the limit; give back room until they fit.
    const clipped = closeOpenMarkdown(safeTruncate(output, budget));
    const truncated = `${clipped}${TRUNCATION_NOTICE}${SEPARATOR}${footer}`;
    if (truncated.length <= MAX_CANONICAL_PR_BODY_LENGTH || budget === 0) return truncated;
    budget = Math.max(0, budget - (truncated.length - MAX_CANONICAL_PR_BODY_LENGTH) - 200);
  }
}
