export async function requestAccess(endpoint: string, unavailable: string, command?: object) {
  const response = await fetch(
    endpoint,
    command
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(command),
        }
      : { cache: "no-store" },
  ).catch(() => {
    throw new Error(unavailable);
  });
  if (response.status >= 500) throw new Error(unavailable);
  const payload: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new Error(unavailable);
  return response;
}
