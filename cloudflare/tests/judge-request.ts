import { runFactoryJudge } from "@/lib/factory-evaluations/judge";

export const artifactId = "73400000-0000-4000-8000-000000000001";
export const model = "openai/gpt-4.1-mini";
export const judgeApiKey = "synthetic-local-judge-key";

/** Asks the real judge for a boolean score of one artifact through `fetcher`. */
export function judge(fetcher: typeof fetch) {
  return runFactoryJudge({
    definition: {
      schemaVersion: 1,
      rubric: "Confirm the retained artifact meets the acceptance conditions.",
      requiredEvidence: ["artifact"],
      scoring: { kind: "boolean", passValue: true },
    },
    evidence: [
      {
        reference: { kind: "artifact", id: artifactId },
        mediaType: "text/plain",
        text: "The retained artifact meets the acceptance conditions.",
      },
    ],
    profile: { model, provider: "openai", allowImage: false, allowVideo: false },
    apiKey: judgeApiKey,
    signal: new AbortController().signal,
    fetcher,
  });
}
