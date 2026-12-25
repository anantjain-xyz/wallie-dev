import fc from "fast-check";

type UnconfirmedReply = {
  kind: "network" | "truncated" | "empty" | "retryable" | "gateway page";
  status: number;
};

/** Every way a write can end without the server confirming or refusing it. */
export const unconfirmedReplies: fc.Arbitrary<UnconfirmedReply> = fc.oneof(
  fc.record({
    kind: fc.constantFrom("network" as const, "truncated", "empty"),
    status: fc.constant(200),
  }),
  fc.record({
    kind: fc.constant("retryable" as const),
    status: fc.constantFrom(408, 429, 500, 503),
  }),
  fc.record({
    kind: fc.constant("gateway page" as const),
    status: fc.constantFrom(403, 404, 413, 502, 504),
  }),
);

export async function answerUnconfirmed({ kind, status }: UnconfirmedReply): Promise<Response> {
  switch (kind) {
    case "network":
      throw new TypeError("Failed to fetch");
    case "truncated":
      return new Response('{"revision":', { status });
    case "empty":
      return Response.json({}, { status });
    case "retryable":
      return Response.json({ error: "Try again." }, { status });
    default:
      return new Response("<html>Bad gateway</html>", { status });
  }
}
