import { redactSecrets } from "@/lib/sandbox/command";

import { isRecord } from "./is-record";
import { redactRunToolText } from "./redact-sensitive-text";
import type { AgentEventToolUse } from "./types";

const MAX_TOOL_JSON_CHARS = 4096;
const MAX_TOOL_TEXT_CHARS = 500;
const BULKY_TOOL_FIELDS = new Set([
  "afterFullFileContent",
  "content",
  "diffString",
  "directoryTreeRoot",
  "fileText",
  "parsingResult",
]);

export type ToolCapture = { truncated: boolean };

export function serializeToolInput(
  input: Record<string, unknown>,
  secrets: Array<string | undefined>,
): Pick<AgentEventToolUse, "input" | "captureTruncated"> {
  const capture = { truncated: false };
  const compacted = compactToolValue(input, secrets, capture, true);
  const text = redactToolJson(JSON.stringify(compacted), secrets, capture);
  return { input: text, ...(capture.truncated ? { captureTruncated: true } : {}) };
}

/** Redacts before truncating, so a cut can never leave part of a secret behind. */
export function redactToolJson(
  encoded: string,
  secrets: Array<string | undefined>,
  capture: ToolCapture,
): string {
  const json = redactRunToolText(redactSecrets(encoded, secrets));
  if (json.length <= MAX_TOOL_JSON_CHARS) return json;
  capture.truncated = true;
  return `${json.slice(0, MAX_TOOL_JSON_CHARS - 15)}…[truncated]`;
}

export function compactToolValue(
  value: unknown,
  secrets: Array<string | undefined>,
  capture: ToolCapture,
  omitBulkyFields: boolean,
  depth = 0,
): unknown {
  if (typeof value === "string") {
    return truncateToolText(redactRunToolText(redactSecrets(value, secrets)), capture);
  }
  if (Array.isArray(value)) {
    if (depth > 4) return value;
    if (value.length > 20) capture.truncated = true;
    return value
      .slice(0, 20)
      .map((item) => compactToolValue(item, secrets, capture, omitBulkyFields, depth + 1));
  }
  if (!isRecord(value) || depth > 4) return value;

  const compacted: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (omitBulkyFields && BULKY_TOOL_FIELDS.has(key)) {
      capture.truncated = true;
      continue;
    }
    compacted[key] = compactToolValue(nested, secrets, capture, omitBulkyFields, depth + 1);
  }
  return compacted;
}

function truncateToolText(value: string, capture: ToolCapture): string {
  if (value.length <= MAX_TOOL_TEXT_CHARS) return value;
  capture.truncated = true;
  return `${value.slice(0, MAX_TOOL_TEXT_CHARS)}…`;
}
