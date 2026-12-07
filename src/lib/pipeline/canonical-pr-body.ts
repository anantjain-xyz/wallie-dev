import { workspaceRunDetailPath, workspaceSessionDetailPath } from "@/lib/routes";

export const CHECKPOINT_SUMMARY_START = "<!-- wallie:checkpoint-summary:start -->";
export const CHECKPOINT_SUMMARY_END = "<!-- wallie:checkpoint-summary:end -->";
export const MAX_MANAGED_PR_BODY_BYTES = 60 * 1024;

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
  stageName: string | null;
  runId: string;
  commitSha: string;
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
    ...(input.artifactId ? { artifact: input.artifactId } : {}),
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

/** Deterministic, marker-delimited GitHub PR description block. */
export function renderCanonicalPrBody(input: CanonicalPrBodyInput): string {
  const lines = [
    CHECKPOINT_SUMMARY_START,
    "## Wallie Review",
    "",
    `- **Session:** [#${input.sessionNumber} ${escapeLinkText(input.sessionTitle)}](${sessionUrl(input)})`,
    `- **Run:** [\`${input.runId}\`](${runUrl(input)})`,
    `- **Accepted commit:** \`${shortSha(input.commitSha)}\``,
    ...(input.stageName ? [`- **Stage:** ${escapeLinkText(input.stageName)}`] : []),
    "",
    "### Visual Proofs",
    "",
    ...renderVisualProofs(input),
    "",
    "### Validation",
    "",
    ...renderValidation(input),
    "",
    CHECKPOINT_SUMMARY_END,
  ];
  const body = lines.join("\n");
  return Buffer.byteLength(body) > MAX_MANAGED_PR_BODY_BYTES
    ? body.slice(0, MAX_MANAGED_PR_BODY_BYTES)
    : body;
}

const LEGACY_STUB =
  /^Wallie session [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\n\nAccepted checkpoint: [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Replace only the managed block, preserving human-authored text outside it. */
export function mergeManagedPrBody(existingBody: string | null, managedSection: string): string {
  const existing = existingBody ?? "";
  const start = existing.indexOf(CHECKPOINT_SUMMARY_START);
  const end = existing.indexOf(CHECKPOINT_SUMMARY_END);
  if (start !== -1 && end !== -1 && end > start) {
    const after = end + CHECKPOINT_SUMMARY_END.length;
    return `${existing.slice(0, start)}${managedSection}${existing.slice(after)}`;
  }
  if (!existing.trim() || LEGACY_STUB.test(existing.trim())) return managedSection;
  return `${existing.replace(/\s+$/, "")}\n\n${managedSection}\n`;
}
