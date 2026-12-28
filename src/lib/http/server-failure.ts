import "server-only";

import { NextResponse } from "next/server";

import { errorCode } from "@/lib/error-code";
import { redactedLogError } from "@/lib/worker/log-error";

/** Keep a failure's own text in the server log, for a caller that gets a fixed sentence. */
export function logServerFailure(step: string, error: unknown) {
  console.error(`[${step}] failed`, { code: errorCode(error), message: redactedLogError(error) });
}

/** Log a failed read or write and answer 500 with a sentence that is safe to show. */
export function serverFailure(step: string, error: unknown, message: string) {
  logServerFailure(step, error);
  return NextResponse.json({ error: message }, { status: 500 });
}
