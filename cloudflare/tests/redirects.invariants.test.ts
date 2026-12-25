import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { runFactoryJudge } from "@/lib/factory-evaluations/judge";
import { fetchRefusingRedirects } from "@/lib/http/refuse-redirects";

const artifactId = "73400000-0000-4000-8000-000000000001";
const model = "openai/gpt-4.1-mini";

/** Answers after building the native request, which is where Workerd rejects a redirect mode. */
function provider(answer: (request: Request) => Response) {
  const requested: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    requested.push(request.url);
    return answer(request);
  };
  return { fetcher, requested };
}

const redirectTo = (status: number, location: string) =>
  new Response(null, { status, headers: { Location: location } });
const redirectStatus = fc.constantFrom(300, 301, 302, 303, 304, 307, 308);
const location = fc.webUrl({ validSchemes: ["https"] });

function judge(fetcher: typeof fetch) {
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
    apiKey: "synthetic-local-judge-key",
    signal: new AbortController().signal,
    fetcher,
  });
}

const verdict = (score: boolean, explanation: string) =>
  Response.json({
    model,
    provider: "openai",
    id: "gen-workerd-judge-fixture",
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            score,
            explanation,
            citations: [{ kind: "artifact", id: artifactId, start: null, end: null }],
          }),
          refusal: null,
        },
      },
    ],
  });

describe("redirects under Workerd", () => {
  // Fix: 68389271 (#719)
  it("sends every judge request once, returns the score it gets, and refuses every redirect", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.record({ score: fc.boolean(), explanation: fc.constantFrom("Met.", "Not met: é") }),
          fc.record({ status: redirectStatus, location }),
        ),
        async (reply) => {
          const { fetcher, requested } = provider(() =>
            "status" in reply
              ? redirectTo(reply.status, reply.location)
              : verdict(reply.score, reply.explanation),
          );
          const { result } = await judge(fetcher);

          expect(result).toMatchObject(
            "status" in reply
              ? { status: "error", reason: "provider_unavailable" }
              : { status: reply.score ? "pass" : "fail" },
          );
          expect(requested).toHaveLength(1);
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 71398acd (#1036)
  it("sends every request of fetchRefusingRedirects once, returns each other response, and throws on every redirect", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.webUrl({ validSchemes: ["https"] }),
        fc.constantFrom("GET", "POST", "PUT", "DELETE"),
        fc.oneof(redirectStatus, fc.constantFrom(200, 201, 204, 400, 401, 404, 429, 500, 503)),
        location,
        async (url, method, status, target) => {
          const { fetcher, requested } = provider(() =>
            status >= 300 && status < 400
              ? redirectTo(status, target)
              : new Response(null, { status }),
          );
          const outcome = await fetchRefusingRedirects(url, { method }, fetcher).then(
            (response) => `returned ${response.status}`,
            (error: unknown) => (error instanceof TypeError ? error.message : "other error"),
          );

          expect(outcome).toBe(
            status >= 300 && status < 400 ? "The request was redirected." : `returned ${status}`,
          );
          expect(requested).toEqual([new URL(url).href]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
