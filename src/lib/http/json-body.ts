import type { z } from "zod";

/** Parse and validate a JSON request body, or build the 400 that names its first problem. */
export async function readJsonBody<Body, Input = Body>(
  request: Request,
  schema: z.ZodType<Body, z.ZodTypeDef, Input>,
  fallbackError: string,
) {
  const refuse = (error: string) =>
    ({ ok: false, response: Response.json({ error }, { status: 400 }) }) as const;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return refuse("Invalid JSON body.");
  }
  const parsed = schema.safeParse(body);
  return parsed.success
    ? ({ ok: true, data: parsed.data } as const)
    : refuse(parsed.error.issues[0]?.message ?? fallbackError);
}
