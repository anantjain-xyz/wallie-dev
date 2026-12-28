import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { privateError } from "@/lib/http/private-json";

/** What both supported zod versions offer. */
type Schema<Command> = {
  safeParse(value: unknown): { success: true; data: Command } | { success: false };
};

/** Read and validate a size-limited JSON command, or build the 413, 415 or 400 to return. */
export async function readPrivateCommand<Command>(
  request: Request,
  schema: Schema<Command>,
  maxBodyBytes: number,
  messages: { tooLarge: string; notJson: string; invalid: string },
) {
  const refuse = (error: string, status: number) =>
    ({ ok: false, response: privateError(error, status) }) as const;
  const raw = await readBoundedJsonBody(request, maxBodyBytes);
  if (!raw.ok) {
    if (raw.code === "request_too_large") return refuse(messages.tooLarge, 413);
    if (raw.code === "unsupported_media_type") return refuse(messages.notJson, 415);
    return refuse(messages.invalid, 400);
  }
  const command = schema.safeParse(raw.body);
  return command.success
    ? ({ ok: true, data: command.data } as const)
    : refuse(messages.invalid, 400);
}
