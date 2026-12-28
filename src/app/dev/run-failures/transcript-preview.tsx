import type {
  RunTranscriptBody,
  RunTranscriptPage,
} from "@/features/wallie/run-transcript-contracts";
import { RunTranscriptLive } from "@/features/wallie/run-transcript-live";

const activity: RunTranscriptBody[] = [
  { kind: "text", payload: { text: "Running the test suite before opening the pull request." } },
  { kind: "progress", payload: { text: "All tests pass. Preparing the summary." } },
];
const ending: RunTranscriptBody[] = [
  { kind: "usage", payload: { inputTokens: 48210, outputTokens: 1934, provenance: "measured" } },
  {
    kind: "terminal",
    payload: { status: "failed", message: "claude CLI exited with code 1: connection reset" },
  },
  { kind: "capture_gap", payload: { reason: "stream_interrupted" } },
  { kind: "capture_end", payload: { status: "interrupted" } },
];

function transcript(runId: string, bodies: RunTranscriptBody[]): RunTranscriptPage {
  return {
    runId,
    runStatus: "error",
    attemptCount: 1,
    expiredAt: null,
    entries: bodies.map((body, index) => ({
      ...body,
      id: `${runId}:${index + 1}`,
      createdAt: new Date(Date.UTC(2026, 10, 8, 14, 0, index * 20)).toISOString(),
      sequence: index + 1,
      // Usage recorded with a completion points back at it.
      causationSequence:
        body.kind === "usage" && bodies[index - 1]?.kind === "terminal" ? index : null,
      truncated: false,
    })),
    olderCursor: null,
    newerCursor: "end",
    hasOlder: false,
    hasNewer: false,
  };
}

/** A failed run that reported usage, as recorded now and as older runs recorded it. */
export function TranscriptPreview() {
  const older: RunTranscriptBody = {
    kind: "terminal",
    payload: {
      status: "incomplete",
      summary: "Claude Code reported usage before a nonzero exit",
    },
  };
  const runs = [
    { id: "failed-run", title: "Failed run", bodies: [...activity, ...ending] },
    { id: "older-failed-run", title: "Older failed run", bodies: [...activity, older, ...ending] },
  ];
  return (
    <div className="mx-auto grid max-w-5xl gap-8 p-6 md:grid-cols-2">
      {runs.map(({ id, title, bodies }) => (
        <section aria-label={title} className="min-w-0 space-y-3" key={id}>
          <h1 className="type-section-title">{title}</h1>
          <RunTranscriptLive
            initialPage={transcript(id, bodies)}
            placement="record"
            runId={id}
            workspaceId="failure-proof-workspace"
          />
        </section>
      ))}
    </div>
  );
}
