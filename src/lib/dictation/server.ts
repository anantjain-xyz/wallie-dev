import "server-only";

import { dictationEnvSchema, defaultDictationModel } from "@/env/server";
import {
  dictationFileExtension,
  dictationTranscriptionResponseSchema,
  normalizeDictationMimeType,
} from "@/lib/dictation/contracts";

const TRANSCRIPTION_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
const TRANSCRIPTION_TIMEOUT_MS = 30_000;

export type DictationFailureCategory =
  | "configuration"
  | "http"
  | "network"
  | "response"
  | "timeout";

export class DictationTranscriptionError extends Error {
  constructor(readonly category: DictationFailureCategory) {
    super(category);
    this.name = "DictationTranscriptionError";
  }
}

export type TranscribeAudioInput = {
  bytes: Uint8Array;
  fileName?: string;
  mimeType: string;
};

export type TranscribeAudioResult = {
  text: string;
};

type ResolvedDictationEnv = {
  apiKey: string;
  model: string;
};

function resolveDictationEnv(env: Record<string, string | undefined>): ResolvedDictationEnv | null {
  const parsed = dictationEnvSchema.safeParse(env);
  if (!parsed.success) return null;
  const apiKey = parsed.data.OPENROUTER_API_KEY;
  if (!apiKey) return null;
  return {
    apiKey,
    model: parsed.data.WALLIE_TRANSCRIPTION_MODEL ?? defaultDictationModel,
  };
}

/**
 * Whether dictation is enabled for this deployment. Requires the shared
 * `OPENROUTER_API_KEY` and an optional allow-listed transcription model.
 */
export function isDictationConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return resolveDictationEnv(env) !== null;
}

/**
 * Transcribe a short audio recording through OpenRouter's OpenAI-compatible
 * Speech-to-Text endpoint. Audio stays in memory; nothing is persisted.
 */
export async function transcribeAudio({
  bytes,
  mimeType,
}: TranscribeAudioInput): Promise<TranscribeAudioResult> {
  const startedAt = performance.now();
  let outcome: "transcribed" | "failed" | "disabled" = "failed";
  let failureCategory: DictationFailureCategory | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  const normalizedMime = normalizeDictationMimeType(mimeType);
  let model = defaultDictationModel;

  try {
    const resolved = resolveDictationEnv(process.env);
    if (!resolved) {
      outcome = "disabled";
      throw new DictationTranscriptionError("configuration");
    }
    model = resolved.model;

    const formData = new FormData();
    formData.append(
      "file",
      new Blob([new Uint8Array(bytes)], { type: normalizedMime }),
      `dictation.${dictationFileExtension(normalizedMime)}`,
    );
    formData.append("model", model);
    formData.append("response_format", "json");

    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        reject(new DictationTranscriptionError("timeout"));
        controller.abort();
      }, TRANSCRIPTION_TIMEOUT_MS);
    });

    const request = async () => {
      const response = await fetch(TRANSCRIPTION_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${resolved.apiKey.trim()}` },
        body: formData,
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) {
        controller.abort();
        throw new DictationTranscriptionError("http");
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new DictationTranscriptionError("response");
      }
      const parsed = dictationTranscriptionResponseSchema.safeParse(body);
      if (!parsed.success) throw new DictationTranscriptionError("response");
      return parsed.data.text;
    };

    // Racing the whole operation also bounds stalled response bodies.
    const text = await Promise.race([request(), deadline]);
    outcome = "transcribed";
    return { text };
  } catch (error) {
    failureCategory = error instanceof DictationTranscriptionError ? error.category : "network";
    throw error instanceof DictationTranscriptionError
      ? error
      : new DictationTranscriptionError(failureCategory);
  } finally {
    clearTimeout(timeout);
    console.info("[dictation]", {
      outcome,
      durationMs: Math.round(performance.now() - startedAt),
      audioBytes: bytes.length,
      model,
      ...(failureCategory ? { failureCategory } : {}),
    });
  }
}
