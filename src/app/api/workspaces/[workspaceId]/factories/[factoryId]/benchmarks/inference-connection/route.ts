import { z } from "zod";

import { benchmarkReplayImageProfileSchema, parseServerEnv } from "@/env/server";
import {
  getBenchmarkInferenceProvider,
  QUALIFIED_BENCHMARK_INFERENCE_PROVIDER as qualifiedProvider,
} from "@/lib/factory-benchmarks/inference-providers";
import {
  factoryResponseHeaders as headers,
  resolveFactoryRouteContext,
} from "@/lib/factories/route-context";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

import { readBenchmarkCommand } from "../mutation-responses";

const id = z.string().uuid();
const connectionSchema = z.object({
  id,
  sandboxConnectionRevision: id,
  profile: benchmarkReplayImageProfileSchema,
  createdAt: z.string().datetime({ offset: true }),
});
// Connections are per provider. An older client sends no provider and
// connects the qualified one. The key's shape depends on the provider, so it
// is checked against that provider's registry entry once the provider is known.
const commands = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("connect"),
      provider: z.string().max(64).optional(),
      apiKey: z.string().trim().min(20).max(1024),
    })
    .strict(),
  z.object({ action: z.literal("revoke"), connectionRevision: id }).strict(),
]);

type Context = { params: Promise<{ workspaceId: string; factoryId: string }> };

function keyRequired(displayName: string) {
  return `Provide a dedicated ${displayName} key or an exact connection revision.`;
}

function unavailableProvider() {
  return Response.json(
    { error: "The benchmark inference provider is unavailable." },
    { status: 400, headers },
  );
}

function connectionError(code?: string) {
  if (code === "42501")
    return Response.json(
      { error: "Factory manager access is required." },
      { status: 403, headers },
    );
  if (code === "PT422")
    return Response.json(
      { error: "Connect Vercel Sandbox before saving benchmark inference." },
      { status: 422, headers },
    );
  if (code === "P0002")
    return Response.json({ error: "The factory is unavailable." }, { status: 404, headers });
  if (code === "P0011")
    return Response.json({ error: "The factory is archived." }, { status: 409, headers });
  if (code === "22023") return unavailableProvider();
  return Response.json(
    { error: "Could not manage the benchmark inference connection." },
    { status: 500, headers },
  );
}

// GET reads the connection of the provider named by `?provider=`, or of the
// qualified provider when the query names none, as an older client expects.
export async function GET(request: Request, { params }: Context) {
  try {
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    const requested = new URL(request.url).searchParams.get("provider");
    const provider =
      requested === null ? qualifiedProvider : getBenchmarkInferenceProvider(requested);
    if (!provider) return unavailableProvider();
    const { data, error } = await createSupabaseAdminClient()
      .rpc("read_factory_benchmark_inference_connection", {
        p_workspace_id: context.workspaceId,
        p_factory_id: context.factoryId,
        p_actor_user_id: context.access.user.id,
        p_provider_id: provider.providerId,
      })
      .abortSignal(request.signal);
    if (error) return connectionError(error.code);
    return Response.json(
      { connection: connectionSchema.nullable().parse(data ?? null) },
      { headers },
    );
  } catch {
    return connectionError();
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    const command = await readBenchmarkCommand(
      request,
      commands,
      keyRequired(qualifiedProvider.displayName),
      4096,
    );
    if (!command.ok) return command.response;
    const scope = {
      p_workspace_id: context.workspaceId,
      p_factory_id: context.factoryId,
      p_actor_user_id: context.access.user.id,
    };
    const admin = createSupabaseAdminClient();
    if (command.data.action === "revoke") {
      const { data, error } = await admin
        .rpc("revoke_factory_benchmark_inference_connection", {
          ...scope,
          p_connection_revision: command.data.connectionRevision,
        })
        .abortSignal(request.signal);
      if (error) return connectionError(error.code);
      return Response.json({ revoked: data === true }, { headers });
    }
    const provider = getBenchmarkInferenceProvider(
      command.data.provider ?? qualifiedProvider.providerId,
    );
    if (!provider) return unavailableProvider();
    if (!provider.apiKeyPattern.test(command.data.apiKey)) {
      return Response.json({ error: keyRequired(provider.displayName) }, { status: 400, headers });
    }
    const profile = parseServerEnv().WALLIE_BENCHMARK_LIVE_IMAGE_PROFILE;
    if (!profile) {
      return Response.json(
        { error: "The managed live replay image is unavailable." },
        { status: 412, headers },
      );
    }
    const { data, error } = await admin
      .rpc("configure_factory_benchmark_inference_connection", {
        ...scope,
        p_encrypted_api_key: encryptSecretValue(command.data.apiKey),
        p_profile: profile,
        p_provider_id: provider.providerId,
      })
      .abortSignal(request.signal);
    if (error) return connectionError(error.code);
    return Response.json({ connection: connectionSchema.parse(data) }, { status: 201, headers });
  } catch {
    return connectionError();
  }
}
