/** The string `code` of a thrown value, such as a PostgREST error's SQLSTATE. */
export function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}
