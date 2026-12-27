import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseStreamJsonLine } from "@/lib/agent-runner/claude-code";
import { parseCodexStreamLine } from "@/lib/agent-runner/codex";
import { parseCursorStreamJsonLine } from "@/lib/agent-runner/cursor";
import { parseOpenCodeLine } from "@/lib/agent-runner/opencode";
import { ToolEventTracker } from "@/lib/agent-runner/tool-event-tracker";
import type { AgentEvent, AgentRunner } from "@/lib/agent-runner/types";
import type { Database } from "@/lib/supabase/database.types";

import { ExecutionOwnershipLostError, RunEventCapture } from "./run-events";

const runId = "21111111-1111-4111-8111-111111111111";
const path = `/tmp/wallie-memory-proposal-${runId}.md`;
const reportPath = `/tmp/wallie-review-dispositions-${runId}.json`;
const note = "PRIVATE-MEMORY-FIXTURE-CANARY";
const callId = "private-proposal-call";
const encode = JSON.stringify;

function capture(adapter: AgentRunner["provider"], enableProtection = true) {
  const recorded: Array<Record<string, unknown>> = [];
  const admin = createClient<Database>("https://supabase.example.test", "fixture", {
    global: {
      fetch: async (_url, request) => {
        recorded.push(JSON.parse(String(request?.body)));
        return Response.json(true);
      },
    },
  });
  const events = new RunEventCapture(admin, {
    jobId: "21111111-1111-4111-8111-111111111112",
    runId,
    attemptCount: 1,
  });
  if (enableProtection) for (const file of [path, reportPath]) events.protectPrivatePath(file);
  events.start(adapter);
  const tools = new ToolEventTracker();
  return {
    recorded,
    async record(eventsToRecord: AgentEvent[]) {
      for (const event of eventsToRecord) {
        const normalized =
          event.type === "tool_use"
            ? tools.start(event)
            : event.type === "tool_result"
              ? tools.finish(event)
              : [event];
        for (const item of normalized) await events.record(item);
      }
    },
  };
}

function claudeWrite() {
  return [
    ...parseStreamJsonLine(
      encode({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: callId,
              name: "Write",
              input: { file_path: path, content: note },
            },
          ],
        },
      }),
    ),
    ...parseStreamJsonLine(
      encode({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: callId, content: note }],
        },
      }),
    ),
  ];
}

function codexWrite() {
  return codexCommand(`printf '%s' '${note}' > '${path}'`);
}

function codexCommand(command: string, id = callId) {
  return parseCodexStreamLine(
    encode({
      type: "item.completed",
      item: {
        type: "command_execution",
        id,
        status: "completed",
        command,
        aggregated_output: note,
        exit_code: 0,
      },
    }),
  );
}

function cursorWrite() {
  return parseCursorStreamJsonLine(
    encode({
      type: "tool_call",
      subtype: "completed",
      call_id: callId,
      tool_call: {
        execToolCall: {
          args: { command: `printf '%s' '${note}' > '${path}'` },
          result: { success: { stdout: note, exitCode: 0 } },
        },
      },
    }),
  ).events;
}

function openCodeWrite() {
  return (
    parseOpenCodeLine(
      encode({
        type: "tool_use",
        part: {
          callID: callId,
          tool: "write",
          state: { status: "completed", input: { filePath: path, content: note }, output: note },
        },
      }),
    )?.events ?? []
  );
}

describe("private factory memory proposal tool activity", () => {
  it("withholds relative private file reads and writes, including results with only body text", async () => {
    const fileName = path.slice(path.lastIndexOf("/") + 1);
    const { record, recorded } = capture("codex");
    const commands = [
      `cd /tmp && printf '%s' '${note}' > './${fileName}'`,
      `cd /tmp && cat '${fileName}'`,
    ];
    for (const [index, command] of commands.entries()) {
      await record(codexCommand(command, `relative-${index}`));
    }
    expect(recorded.filter((event) => event.p_kind === "tool_call")).toHaveLength(2);
    expect(recorded.filter((event) => event.p_kind === "tool_result")).toHaveLength(2);
    expect(encode(recorded)).not.toContain(note);
    expect(encode(recorded)).not.toContain(fileName);
  });

  it.each([
    ["claude-code", claudeWrite],
    ["codex", codexWrite],
    ["cursor", cursorWrite],
    ["opencode", openCodeWrite],
  ] as const)(
    "withholds the direct %s write and its correlated output before persistence",
    async (adapter, write) => {
      const { record, recorded } = capture(adapter);
      await record(write());
      const [call, result] = recorded;
      expect(recorded).toHaveLength(2);
      expect(call).toMatchObject({
        p_kind: "tool_call",
        p_payload: {
          tool: "Private memory proposal",
          input: "[Private memory proposal content withheld.]",
        },
      });
      expect(result).toMatchObject({
        p_kind: "tool_result",
        p_causation_sequence: call.p_sequence,
        p_payload: {
          tool: "Private memory proposal",
          output: "[Private memory proposal content withheld.]",
          status: "success",
        },
      });
      expect(encode(recorded)).not.toContain(note);
      expect(encode(recorded)).not.toContain(path);
    },
  );

  it.each([path, reportPath])("withholds activity on every protected file (%s)", async (file) => {
    const { record, recorded } = capture("codex");
    await record(codexCommand(`printf '%s' '${note}' > '${file}'`));
    expect(recorded.map((event) => event.p_kind)).toEqual(["tool_call", "tool_result"]);
    expect(encode(recorded)).not.toContain(note);
    expect(encode(recorded)).not.toContain(file);
  });

  it("does not withhold normal matched tool activity while a proposal path is protected", async () => {
    const { record, recorded } = capture("claude-code");
    await record([
      { type: "tool_use", tool: "Bash", input: '{"command":"pnpm test"}', callId },
      {
        type: "tool_result",
        tool: "Bash",
        output: "All checks passed.",
        status: "success",
        callId,
      },
    ]);
    expect(recorded[0]).toMatchObject({
      p_payload: { tool: "Bash", input: '{"command":"pnpm test"}' },
    });
    expect(recorded[1]).toMatchObject({
      p_payload: { tool: "Bash", output: "All checks passed." },
    });
  });

  it("withholds output that arrives without attributable input only when protection is armed", async () => {
    const raw = encode({
      type: "tool_call",
      subtype: "completed",
      tool_call: { execToolCall: { result: { success: { stdout: note, exitCode: 0 } } } },
    });
    const unmatched = parseCursorStreamJsonLine(raw).events;
    const protectedCapture = capture("cursor");
    await protectedCapture.record(unmatched);
    expect(protectedCapture.recorded).toMatchObject([
      { p_kind: "capture_gap", p_payload: { reason: "missing_tool_call" } },
      { p_kind: "tool_result", p_payload: { output: "[Unmatched tool output withheld.]" } },
    ]);
    expect(encode(protectedCapture.recorded)).not.toContain(note);
    const normalCapture = capture("cursor", false);
    await normalCapture.record(unmatched);
    expect(encode(normalCapture.recorded)).toContain(note);
  });
});

describe("consecutive unsupported provider events", () => {
  // The parser does not know this line type, so it becomes an unsupported gap.
  const [gap] = parseCursorStreamJsonLine(encode({ type: "fixture_unknown" })).events;
  const text: AgentEvent = { type: "text", text: "Working" };

  function setup() {
    const rows: Array<Record<string, unknown>> = [];
    const state = { owned: true };
    const admin = createClient<Database>("https://supabase.example.test", "fixture", {
      global: {
        fetch: async (_url, request) => {
          if (state.owned) rows.push(JSON.parse(String(request?.body)));
          return Response.json(state.owned);
        },
      },
    });
    const events = new RunEventCapture(admin, {
      jobId: "21111111-1111-4111-8111-111111111112",
      runId,
      attemptCount: 1,
    });
    events.start("cursor");
    return { events, rows, state };
  }

  const coverageOf = (rows: Array<Record<string, unknown>>) => rows.at(-1)?.p_payload;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores a burst once and still counts every event", async () => {
    const { events, rows } = setup();
    for (let i = 0; i < 500; i++) await events.record(gap);
    expect(rows).toHaveLength(1);
    await events.finish("complete");
    expect(rows.map((row) => [row.p_sequence, row.p_kind])).toEqual([
      [1, "capture_gap"],
      [2, "capture_end"],
    ]);
    expect(coverageOf(rows)).toMatchObject({ coverage: { unsupportedEvents: 500 } });
  });

  it("writes again every 10 seconds so run activity stays fresh", async () => {
    const { events, rows } = setup();
    for (let second = 0; second <= 30; second++) {
      await events.record(gap);
      vi.advanceTimersByTime(1_000);
    }
    expect(rows.map((row) => row.p_sequence)).toEqual([1, 2, 3, 4]);
    await events.finish("complete");
    expect(coverageOf(rows)).toMatchObject({ coverage: { unsupportedEvents: 31 } });
  });

  it("keeps gaps on both sides of a real event, in order", async () => {
    const { events, rows } = setup();
    for (const event of [gap, gap, text, gap, gap]) await events.record(event);
    expect(rows.map((row) => [row.p_sequence, row.p_kind])).toEqual([
      [1, "capture_gap"],
      [2, "text"],
      [3, "capture_gap"],
    ]);
  });

  it("stores every gap that has another reason or names a call", async () => {
    const { events, rows } = setup();
    const others: AgentEvent[] = [
      { type: "capture_gap", reason: "missing_tool_call" },
      { type: "capture_gap", reason: "missing_tool_call" },
      { type: "capture_gap", reason: "missing_tool_result" },
      { type: "capture_gap", reason: "unsupported_event", callId },
      { type: "capture_gap", reason: "unsupported_event", callId },
    ];
    for (const event of [gap, ...others]) await events.record(event);
    expect(rows).toHaveLength(6);
  });

  it("does not merge a plain gap into one that names a call", async () => {
    const { events, rows } = setup();
    await events.record({ type: "capture_gap", reason: "unsupported_event", callId });
    for (const event of [gap, gap]) await events.record(event);
    expect(rows.map((row) => row.p_sequence)).toEqual([1, 2]);
  });

  it("detects lost ownership at the next write and an abort at once", async () => {
    const { events, state } = setup();
    await events.record(gap);
    state.owned = false;
    await events.record(gap);
    await expect(events.record(gap, AbortSignal.abort())).rejects.toThrow();
    vi.advanceTimersByTime(10_000);
    await expect(events.record(gap)).rejects.toBeInstanceOf(ExecutionOwnershipLostError);
  });
});
