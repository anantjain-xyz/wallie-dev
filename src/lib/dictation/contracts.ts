import { z } from "zod";

/** Maximum upload accepted by the transcription route (4 MB, below Vercel's 4.5 MB body cap). */
export const MAX_DICTATION_BYTES = 4 * 1024 * 1024;

/** Recordings auto-stop and transcribe at three minutes. */
export const MAX_DICTATION_DURATION_MS = 180_000;

/** Audio containers produced by browser `MediaRecorder` implementations and memos. */
export const ALLOWED_DICTATION_AUDIO_MIME_TYPES = [
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/mpeg",
  "audio/wav",
  "audio/flac",
  "audio/aac",
] as const;

export type AllowedDictationAudioMimeType = (typeof ALLOWED_DICTATION_AUDIO_MIME_TYPES)[number];

export const dictationTranscriptionResponseSchema = z.object({
  text: z.string(),
});
export type DictationTranscriptionResponse = z.infer<typeof dictationTranscriptionResponseSchema>;

const extensionByMimeType: Record<AllowedDictationAudioMimeType, string> = {
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/m4a": "m4a",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/webm": "webm",
};

/** Strip `;codecs=…` parameters and normalize casing/whitespace. */
export function normalizeDictationMimeType(value: string): string {
  return value.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function isAllowedDictationMimeType(value: string): value is AllowedDictationAudioMimeType {
  return (ALLOWED_DICTATION_AUDIO_MIME_TYPES as readonly string[]).includes(
    normalizeDictationMimeType(value),
  );
}

/** Resolve a safe upload filename extension for an accepted MIME type. */
export function dictationFileExtension(mimeType: string): string {
  const normalized = normalizeDictationMimeType(mimeType);
  return extensionByMimeType[normalized as AllowedDictationAudioMimeType] ?? "webm";
}
