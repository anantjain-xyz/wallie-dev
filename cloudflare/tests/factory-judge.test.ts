import { expect, it, vi } from "vitest";

import { artifactId, judge, judgeApiKey, model } from "./judge-request";

it("constructs a native Workerd request and accepts the fixed judge response", async () => {
  const fetcher = vi.fn<typeof fetch>(async (input, options) => {
    const request = new Request(input, options);
    expect(request.method).toBe("POST");
    expect(request.redirect).toBe("manual");
    expect(request.headers.get("Authorization")).toBe(`Bearer ${judgeApiKey}`);
    return Response.json({
      model,
      provider: "openai",
      id: "gen-workerd-judge-fixture",
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              score: true,
              explanation: "The retained evidence meets the rubric.",
              citations: [{ kind: "artifact", id: artifactId, start: null, end: null }],
            }),
            refusal: null,
          },
        },
      ],
    });
  });

  expect(await judge(fetcher)).toMatchObject({ result: { status: "pass" } });
  expect(fetcher).toHaveBeenCalledOnce();
});
