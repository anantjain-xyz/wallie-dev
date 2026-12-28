const headers = { "Cache-Control": "private, no-store" };

export function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers });
}

export function privateError(error: string, status: number) {
  return privateJson({ error }, status);
}
