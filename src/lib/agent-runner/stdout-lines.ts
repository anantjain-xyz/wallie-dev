import type { SandboxExecHandle } from "@/lib/sandbox/types";

/** Yields each stdout line, then any unterminated last line. Blank lines are yielded too. */
export async function* readStdoutLines(
  proc: Pick<SandboxExecHandle, "logs">,
  onStderr: (data: string) => void,
  signal?: AbortSignal,
): AsyncIterable<string> {
  let buffered = "";
  for await (const log of proc.logs()) {
    signal?.throwIfAborted();
    if (log.stream === "stderr") {
      onStderr(log.data);
      continue;
    }
    buffered += log.data;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    yield* lines;
  }
  if (buffered.trim()) yield buffered;
}
