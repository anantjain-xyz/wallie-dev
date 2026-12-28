/** Map the SQLSTATE of a manager-only setting save to the response its route returns. */
export function settingSaveErrorResponse(
  code: string,
  invalidCodes: readonly string[],
  messages: { stale: string; invalid: string; failed: string },
) {
  const refuse = (error: string, status: number) => Response.json({ error }, { status });
  if (code === "PT409") return refuse(messages.stale, 409);
  if (code === "42501") return refuse("Workspace admin access is required.", 403);
  if (invalidCodes.includes(code)) return refuse(messages.invalid, 400);
  return refuse(messages.failed, 500);
}
