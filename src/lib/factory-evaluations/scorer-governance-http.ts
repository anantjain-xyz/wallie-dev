import "server-only";

import { z } from "zod";

import {
  factoryResponseHeaders as headers,
  resolveFactoryRouteContext,
} from "@/lib/factories/route-context";
import { readPrivateCommand } from "@/lib/http/private-command";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

import type { ScorerGovernanceActor } from "./scorer-governance";

const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const failures: Record<string, { status: number; message: string }> = {
  "42501": { status: 403, message: "You do not have permission for this scorer action." },
  P0002: { status: 404, message: "The requested scorer or evaluation is unavailable." },
  P0011: { status: 409, message: "This factory is archived." },
  PT409: {
    status: 409,
    message: "Scorer governance settings changed or admission is paused. Reload before retrying.",
  },
  PT422: {
    status: 422,
    message: "The exact retained evidence required by this revision is unavailable.",
  },
  "22023": { status: 422, message: "The selected scorer action is invalid." },
};

type CommandScope = { workspaceId: string; factoryId: string };
type Admin = Pick<ReturnType<typeof createSupabaseAdminClient>, "rpc">;

export function scorerGovernanceFailure(
  error: unknown,
  fallback = "Could not apply the scorer action.",
) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const failure =
    typeof code === "string" && Object.hasOwn(failures, code) ? failures[code] : undefined;
  return Response.json(
    { error: failure?.message ?? fallback },
    { status: failure?.status ?? 500, headers },
  );
}

export async function handleScorerGovernanceCommand<Command>(
  request: Request,
  params: Promise<CommandScope>,
  targetId: string,
  schema: z.ZodType<Command>,
  apply: (
    client: Admin,
    scope: ScorerGovernanceActor,
    targetId: string,
    input: Command,
  ) => Promise<unknown>,
) {
  const target = id.safeParse(targetId);
  if (!target.success)
    return Response.json(
      { error: "Provide a valid scorer or evaluation ID." },
      { status: 400, headers },
    );
  try {
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    const command = await readPrivateCommand(request, schema, 8 * 1024, {
      tooLarge: "The scorer request is too large.",
      notJson: "Send the scorer action as JSON.",
      invalid: "Check the scorer action fields and try again.",
    });
    if (!command.ok) return command.response;
    const result = await apply(
      createSupabaseAdminClient(),
      {
        workspaceId: context.access.workspace.id,
        factoryId: context.factoryId,
        actorUserId: context.access.user.id,
      },
      target.data,
      command.data,
    );
    return Response.json(result, { headers });
  } catch (error) {
    return scorerGovernanceFailure(error);
  }
}
