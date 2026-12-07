"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  MAX_DICTATION_BYTES,
  MAX_DICTATION_DURATION_MS,
  dictationFileExtension,
  dictationTranscriptionResponseSchema,
} from "@/lib/dictation/contracts";

export type DictationState = "idle" | "requesting" | "recording" | "transcribing";

export type UseDictationOptions = {
  onTranscript: (text: string) => void;
  onBusyChange?: (busy: boolean) => void;
  workspaceId: string;
  maxDurationMs?: number;
};

export type UseDictationResult = {
  cancel: () => void;
  clearError: () => void;
  elapsedSeconds: number;
  error: string | null;
  isBusy: boolean;
  start: () => void;
  state: DictationState;
  stop: () => void;
  supported: boolean;
};

const PREFERRED_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
];

const subscribeToNothing = () => () => undefined;

function isMediaRecorderAvailable() {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined"
  );
}

/** SSR-safe check for `MediaRecorder` + `getUserMedia` support. */
export function useDictationSupported() {
  return useSyncExternalStore(subscribeToNothing, isMediaRecorderAvailable, () => false);
}

function preferredMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  return PREFERRED_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

function microphoneErrorMessage(error: unknown) {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Microphone access was denied. Allow it in your browser settings and try again.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No microphone was found. Connect one and try again.";
    case "NotReadableError":
    case "TrackStartError":
      return "Your microphone is busy in another app. Close it and try again.";
    default:
      return "Couldn't start recording. Try again.";
  }
}

async function responseErrorMessage(response: Response) {
  try {
    const body: unknown = await response.json();
    if (
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof body.error === "string" &&
      body.error.trim()
    ) {
      return body.error;
    }
  } catch {
    // Fall through to status-based copy.
  }
  if (response.status === 429) return "Too many dictation requests. Wait a moment and try again.";
  if (response.status === 413) return "That recording is too large. Try a shorter note.";
  return "Dictation is temporarily unavailable. Try again.";
}

/**
 * Record-then-transcribe dictation. Audio stays in memory until the
 * transcription request finishes; unmount/cancel stops the recorder, releases
 * every microphone track, and aborts any in-flight request.
 */
export function useDictation({
  maxDurationMs = MAX_DICTATION_DURATION_MS,
  onBusyChange,
  onTranscript,
  workspaceId,
}: UseDictationOptions): UseDictationResult {
  const supported = useSyncExternalStore(subscribeToNothing, isMediaRecorderAvailable, () => false);
  const [state, setState] = useState<DictationState>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const stateRef = useRef<DictationState>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedAtRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const discardRef = useRef(false);
  const onTranscriptRef = useRef(onTranscript);
  const onBusyChangeRef = useRef(onBusyChange);
  const workspaceIdRef = useRef(workspaceId);

  onTranscriptRef.current = onTranscript;
  onBusyChangeRef.current = onBusyChange;
  workspaceIdRef.current = workspaceId;

  const updateState = useCallback((next: DictationState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (autoStopRef.current !== null) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
  }, []);

  const releaseStream = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
  }, []);

  const teardownRecording = useCallback(
    ({ discard }: { discard: boolean }) => {
      clearTimers();
      if (discard) chunksRef.current = [];
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder && recorder.state !== "inactive") {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        try {
          recorder.stop();
        } catch {
          // Ignore: the recorder may already be stopping.
        }
      }
      releaseStream();
    },
    [clearTimers, releaseStream],
  );

  const transcribe = useCallback(
    async (blob: Blob) => {
      updateState("transcribing");
      if (blob.size > MAX_DICTATION_BYTES) {
        setError("That recording is too large. Try a shorter note.");
        updateState("idle");
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const formData = new FormData();
        formData.append(
          "file",
          blob,
          `dictation.${dictationFileExtension(blob.type || "audio/webm")}`,
        );
        const response = await fetch(
          `/api/workspaces/${encodeURIComponent(workspaceIdRef.current)}/dictation/transcribe`,
          { body: formData, method: "POST", signal: controller.signal },
        );
        if (!response.ok) {
          throw new Error(await responseErrorMessage(response));
        }
        const parsed = dictationTranscriptionResponseSchema.safeParse(await response.json());
        if (!parsed.success) {
          throw new Error("Dictation returned an unreadable response. Try again.");
        }
        const text = parsed.data.text.trim();
        if (!text) {
          throw new Error("We didn't catch any speech. Try again.");
        }
        if (mountedRef.current && !controller.signal.aborted) {
          onTranscriptRef.current(text);
        }
      } catch (caught) {
        if (!controller.signal.aborted && mountedRef.current) {
          setError(caught instanceof Error ? caught.message : "Dictation failed. Try again.");
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (mountedRef.current) updateState("idle");
      }
    },
    [updateState],
  );

  const stop = useCallback(() => {
    if (stateRef.current !== "recording") return;
    const recorder = recorderRef.current;
    clearTimers();
    if (!recorder || recorder.state === "inactive") {
      teardownRecording({ discard: false });
      updateState("idle");
      return;
    }
    try {
      recorder.stop();
      updateState("transcribing");
    } catch {
      teardownRecording({ discard: false });
      updateState("idle");
    }
  }, [clearTimers, teardownRecording, updateState]);

  const cancel = useCallback(() => {
    discardRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    teardownRecording({ discard: true });
    setElapsedSeconds(0);
    setError(null);
    updateState("idle");
  }, [teardownRecording, updateState]);

  const clearError = useCallback(() => setError(null), []);

  const start = useCallback(async () => {
    if (!supported || stateRef.current !== "idle") return;
    setError(null);
    setElapsedSeconds(0);
    discardRef.current = false;
    updateState("requesting");

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (caught) {
      if (!mountedRef.current) return;
      setError(microphoneErrorMessage(caught));
      updateState("idle");
      return;
    }

    if (!mountedRef.current || discardRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      updateState("idle");
      return;
    }

    let recorder: MediaRecorder;
    try {
      const mimeType = preferredMimeType();
      const options: MediaRecorderOptions = { audioBitsPerSecond: 32_000 };
      if (mimeType) options.mimeType = mimeType;
      recorder = new MediaRecorder(stream, options);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      setError("This browser can't record audio. Try another browser.");
      updateState("idle");
      return;
    }

    streamRef.current = stream;
    recorderRef.current = recorder;
    chunksRef.current = [];

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => {
      const chunks = chunksRef.current;
      chunksRef.current = [];
      releaseStream();
      clearTimers();
      setElapsedSeconds(0);
      if (discardRef.current) {
        discardRef.current = false;
        return;
      }
      const type = recorder.mimeType || chunks[0]?.type || "audio/webm";
      const blob = new Blob(chunks, { type });
      if (chunks.length === 0 || blob.size === 0) {
        setError("No audio was captured. Try again.");
        updateState("idle");
        return;
      }
      void transcribe(blob);
    };

    try {
      recorder.start();
    } catch {
      teardownRecording({ discard: true });
      setError("Couldn't start recording. Try again.");
      updateState("idle");
      return;
    }

    startedAtRef.current = Date.now();
    updateState("recording");
    intervalRef.current = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 1_000);
    autoStopRef.current = setTimeout(() => stop(), maxDurationMs);
  }, [
    clearTimers,
    maxDurationMs,
    releaseStream,
    stop,
    supported,
    teardownRecording,
    transcribe,
    updateState,
  ]);

  const isBusy = state === "requesting" || state === "recording" || state === "transcribing";

  useEffect(() => {
    onBusyChangeRef.current?.(isBusy);
  }, [isBusy]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      clearTimers();
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder && recorder.state !== "inactive") {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        try {
          recorder.stop();
        } catch {
          // Ignore.
        }
      }
      chunksRef.current = [];
      releaseStream();
    };
  }, [clearTimers, releaseStream]);

  return {
    cancel,
    clearError,
    elapsedSeconds,
    error,
    isBusy,
    start: () => void start(),
    state,
    stop,
    supported,
  };
}
