import { randomUUID } from "node:crypto";

import type { SandboxHandle } from "@/lib/sandbox/types";

import type { AgentEvent, AgentRunnerStartInput } from "./types";

/** Harness state must never be part of the repository the agent can commit. */
export async function prepareRunnerDirectory(
  provider: string,
  sandbox: SandboxHandle,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const directory = `/tmp/wallie-${provider}-${randomUUID()}`;
  const process = await sandbox.exec("mkdir", ["-m", "700", directory], {
    cwd: "/tmp",
    signal,
  });
  if ((await process.exitCode) !== 0) {
    throw new Error("Could not create a private agent directory.");
  }
  signal?.throwIfAborted();
  return directory;
}

function joinedText(events: AgentEvent[], type: "text" | "progress"): string {
  return events.flatMap((event) => (event.type === type ? [event.text] : [])).join("");
}

/** The event of this type that holds the character at `position`, or the end of the events. */
function eventIndexAt(events: AgentEvent[], type: "text" | "progress", position: number): number {
  let offset = 0;
  for (const [index, event] of events.entries()) {
    if (event.type !== type) continue;
    offset += event.text.length;
    if (offset > position) return index;
  }
  return events.length;
}

/**
 * Shorter values are treated as configuration: redacting them everywhere would
 * corrupt run output. Matches the source checkpoint scan.
 */
export const MIN_SENSITIVE_VALUE_LENGTH = 8;

/** Each invocation owns its current secrets; runners register only authorized credentials. */
export class AgentOutputSafety {
  private readonly secrets: string[] = [];

  constructor(
    secrets: AgentRunnerStartInput["secrets"],
    private readonly onSensitiveValue?: AgentRunnerStartInput["onSensitiveValue"],
  ) {
    for (const secret of secrets ?? []) this.addSecret(secret);
  }

  addSecret(secret: string | undefined): void {
    if (!secret) return;
    this.secrets.push(secret);
    this.registerSensitiveValue(secret);
    // Codex subscription auth is a JSON envelope. Redact individual tokens as
    // well as the envelope, including when the CLI prints a reformatted cache.
    let fields: unknown;
    try {
      fields = JSON.parse(secret);
    } catch {
      // API keys and access tokens are normally scalar strings.
      return;
    }
    this.addSecretFields(fields);
  }

  redact(value: string): string {
    return this.secretVariants().reduce(
      (text, secret) => text.replaceAll(secret, "[REDACTED]"),
      value,
    );
  }

  async *events(
    source: AsyncIterable<AgentEvent>,
    signal?: AbortSignal,
  ): AsyncIterable<AgentEvent> {
    let pending: AgentEvent[] = [];
    try {
      for await (const event of source) {
        signal?.throwIfAborted();
        pending.push(this.sanitizeNonTextEvent(event));
        // NDJSON parsers assemble transport chunks. This boundary also protects
        // credentials split between semantic text deltas, including when tool
        // or progress events arrive between them. Preserve original event order
        // and boundaries so artifact assembly does not introduce new line breaks.
        // Retained events stay unredacted: a whole secret can be the start of a
        // longer one, which only its original text can still match.
        const retainFrom = this.pendingSecretEventIndex(pending);
        const released = this.redactPending(pending).slice(0, retainFrom);
        pending = pending.slice(retainFrom);
        yield* released;
      }
      signal?.throwIfAborted();
      yield* this.redactPending(pending);
    } catch (error) {
      // SDK/setup failures can embed command environment or credential JSON.
      // Never retain an unsanitized cause/stack on the error crossing this edge.
      const sanitized = new Error(
        this.redact(error instanceof Error ? error.message : String(error)),
      );
      sanitized.name = error instanceof Error ? error.name : "AgentRunnerError";
      throw sanitized;
    }
  }

  private sanitizeNonTextEvent(event: AgentEvent): AgentEvent {
    switch (event.type) {
      case "tool_use":
        return { ...event, tool: this.redact(event.tool), input: this.redact(event.input) };
      case "tool_result":
        return { ...event, tool: this.redact(event.tool), output: this.redact(event.output) };
      case "completion":
        return {
          ...event,
          summary: this.redact(event.summary),
          ...(event.finalOutput !== undefined
            ? { finalOutput: this.redact(event.finalOutput) }
            : {}),
        };
      case "error":
        return { ...event, message: this.redact(event.message) };
      default:
        return event;
    }
  }

  private redactPending(events: AgentEvent[]): AgentEvent[] {
    return this.redactTextEvents(this.redactTextEvents(events, "text"), "progress");
  }

  /** Every secret in the text, in order, with overlapping ones merged. */
  private secretRanges(text: string): Array<{ start: number; end: number }> {
    const ranges: Array<{ start: number; end: number }> = [];
    for (const secret of this.secretVariants()) {
      for (
        let start = text.indexOf(secret);
        start !== -1;
        start = text.indexOf(secret, start + secret.length)
      ) {
        ranges.push({ start, end: start + secret.length });
      }
    }
    ranges.sort((left, right) => left.start - right.start || right.end - left.end);
    const merged: typeof ranges = [];
    for (const range of ranges) {
      const previous = merged.at(-1);
      if (previous && range.start < previous.end) previous.end = Math.max(previous.end, range.end);
      else merged.push({ ...range });
    }
    return merged;
  }

  private redactTextEvents(events: AgentEvent[], type: "text" | "progress"): AgentEvent[] {
    const text = joinedText(events, type);
    const ranges = this.secretRanges(text);
    if (!ranges.length) return events;
    let offset = 0;
    return events.map((event) => {
      if (event.type !== type) return event;
      const start = offset;
      const end = start + event.text.length;
      offset = end;
      let cursor = start;
      let safeText = "";
      for (const match of ranges) {
        if (match.end <= start || match.start >= end) continue;
        safeText += text.slice(cursor, Math.max(cursor, match.start));
        if (match.start >= start) safeText += "[REDACTED]";
        cursor = Math.min(end, match.end);
      }
      safeText += text.slice(cursor, end);
      return { ...event, text: safeText };
    });
  }

  /** The first event to retain: from there on, text can still be part of a secret. */
  private pendingSecretEventIndex(events: AgentEvent[]): number {
    const channels = (["text", "progress"] as const).map((type) => {
      const text = joinedText(events, type);
      return {
        type,
        unfinished: this.unfinishedSecretStart(text),
        ranges: this.secretRanges(text),
      };
    });
    let index = Math.min(
      ...channels.map(({ type, unfinished }) => eventIndexAt(events, type, unfinished)),
    );
    // Do not release the first part of a secret whose rest is retained.
    for (let settled = false; !settled; ) {
      settled = true;
      for (const { type, ranges } of channels) {
        const cut = joinedText(events.slice(0, index), type).length;
        const split = ranges.find((range) => range.start < cut && range.end > cut);
        if (!split) continue;
        index = eventIndexAt(events, type, split.start);
        settled = false;
      }
    }
    return index;
  }

  /** Where the longest end of the text that a secret starts with begins. */
  private unfinishedSecretStart(text: string): number {
    let suffixLength = 0;
    for (const candidate of this.secretVariants()) {
      for (
        let length = Math.min(text.length, candidate.length - 1);
        length > suffixLength;
        length--
      ) {
        if (text.endsWith(candidate.slice(0, length))) {
          suffixLength = length;
          break;
        }
      }
    }
    return text.length - suffixLength;
  }

  private secretVariants(): string[] {
    return [
      ...new Set(
        this.secrets.flatMap((secret) => [
          secret,
          encodeURIComponent(secret),
          JSON.stringify(secret).slice(1, -1),
        ]),
      ),
    ].sort((left, right) => right.length - left.length);
  }

  private addSecretFields(value: unknown): void {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === "string" && /token|secret|api[_-]?key|password|credential/i.test(key)) {
        if (child.length < MIN_SENSITIVE_VALUE_LENGTH) continue;
        this.secrets.push(child);
        this.registerSensitiveValue(child);
      } else if (typeof child === "object") {
        this.addSecretFields(child);
      }
    }
  }

  private registerSensitiveValue(value: string): void {
    try {
      this.onSensitiveValue?.(value);
    } catch {
      // Fail closed without retaining a callback error that could echo a value.
      throw new Error("Could not register runtime material for source checkpoint safety.");
    }
  }
}
