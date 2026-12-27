type Result = { data: unknown; error: unknown };
type Data<R extends Result> = NonNullable<Extract<R, { error: null }>["data"]>;

/** The app, Supabase or database URL of a disposable local stack; anything else is refused. */
export function loopbackUrl(value: string | undefined, protocol: "http:" | "postgresql:") {
  if (!value) throw new Error("Set the disposable app, Supabase and database URLs.");
  const url = new URL(value);
  if (url.protocol !== protocol || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Browser qualification requires loopback services.");
  }
  return url;
}

/** Throws a failed operation's error. A mutation without a select succeeds with no data. */
export async function checked<R extends Result>(operation: PromiseLike<R>) {
  const { data, error } = await operation;
  if (error) throw error;
  return data as Data<R>;
}

/** The row an operation must return. */
export async function row<R extends Result>(operation: PromiseLike<R>) {
  const data = await checked(operation);
  if (data == null) throw new Error("A fixture row is missing.");
  return data;
}
