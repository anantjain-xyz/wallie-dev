/** The error code a route answered in its JSON body, or null when it named none. Client-safe. */
export function responseCode(body: unknown) {
  return body && typeof body === "object" && "code" in body && typeof body.code === "string"
    ? body.code
    : null;
}
