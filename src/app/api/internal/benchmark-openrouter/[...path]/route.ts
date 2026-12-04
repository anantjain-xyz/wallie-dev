import { benchmarkInferenceRelayHandler } from "@/lib/factory-benchmarks/inference-relay-route";

export const runtime = "nodejs";
export const maxDuration = 300;

export const POST = benchmarkInferenceRelayHandler("openrouter");
