import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { FEEDBACK_TRACE_TURNS, type FeedbackTrace, resolveT3ToolName } from "./FeedbackReport.ts";
import { scrubFeedbackText } from "@t3tools/shared/feedbackScrub";

const MAX_ENTRIES = 80;
const MAX_TEXT_CHARS = 1_000;
// Keeps one `agent.feedback` event small next to the 20 a telemetry batch holds.
const FEEDBACK_TRACE_MAX_BYTES = 16_000;

export const FEEDBACK_TRACE_ITEM_TYPES = [
  "user_message",
  "assistant_message",
  "dynamic_tool",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "subagent",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;

// Claude, Codex and Copilot namespace or mark tools from other MCP servers; other harnesses name them
// like built-ins, so there every tool that is not T3's could be one.
const NAMES_BUILT_IN_TOOLS: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "githubCopilot",
]);
const BUILT_IN_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;
/** Every tool from the user's other MCP servers, whose names describe their setup. */
const OTHER_TOOL = "mcp";

type Entry = FeedbackTrace["entries"][number];

const toolName = (
  item: OrchestrationV2TurnItem,
  t3Tools: ReadonlyArray<string>,
  namesBuiltIns: boolean,
): string => {
  if (item.type === "command_execution") return "shell";
  if (item.type !== "dynamic_tool") return item.type;
  const name = item.toolName ?? "";
  const t3 = resolveT3ToolName(name, t3Tools);
  if (t3 !== undefined) return t3;
  return namesBuiltIns &&
    item.toolSource?.kind !== "integration" &&
    !/^mcp/iu.test(name) &&
    BUILT_IN_NAME.test(name)
    ? name
    : OTHER_TOOL;
};

const outcome = (item: OrchestrationV2TurnItem): NonNullable<Entry["outcome"]> => {
  if (item.status === "failed") return "error";
  if (item.status !== "completed") return "unfinished";
  return item.type === "command_execution" &&
    ((item.exitCode ?? 0) !== 0 || item.outputIndicatesFailure === true)
    ? "error"
    : "ok";
};

const bytes = (trace: FeedbackTrace) => Buffer.byteLength(JSON.stringify(trace));

/** Started turns outlined for a report spanning `turns`. No more than the entry cap could fit. */
export const feedbackTraceWindow = (turns: number) =>
  Math.min(Math.max(FEEDBACK_TRACE_TURNS, turns), MAX_ENTRIES);

/**
 * The outline of the last few started turns: who spoke and which tools ran, with no text, input,
 * or output. With `withText`, also the scrubbed message text of the last `turns` of them.
 */
export const buildFeedbackTrace = (input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly turns: number;
  readonly withText: boolean;
  readonly sensitive: ReadonlyArray<string>;
  readonly t3Tools: ReadonlyArray<string>;
  readonly driverOf: (run: OrchestrationV2Run) => string | undefined;
  readonly submittingRunId: OrchestrationV2Run["id"];
}): FeedbackTrace => {
  const window = feedbackTraceWindow(input.turns);
  const started = input.runs
    .filter((run) => run.startedAt !== null)
    .toSorted((a, b) => a.ordinal - b.ordinal);
  const runs = started.slice(-window);
  const firstTextTurn = input.withText ? runs.length - input.turns + 1 : Infinity;
  const turnOf = new Map(runs.map((run, index) => [run.id, { turn: index + 1, run }] as const));
  // The `t3_feedback` call making this report is still running; listed, it reads as a hung call.
  const submitting = (item: OrchestrationV2TurnItem) =>
    item.runId === input.submittingRunId &&
    item.type === "dynamic_tool" &&
    outcome(item) === "unfinished" &&
    resolveT3ToolName(item.toolName ?? "", input.t3Tools) === "t3_feedback";
  // Asked for more turns than the window holds, in a thread long enough to have them.
  let truncated = input.turns > window && started.length >= window;
  const entries = input.items
    .filter(
      (item) =>
        item.parentItemId === null &&
        item.runId !== null &&
        turnOf.has(item.runId) &&
        !submitting(item),
    )
    .map((item) => ({ item, ...turnOf.get(item.runId!)! }))
    .toSorted((a, b) => a.turn - b.turn || a.item.ordinal - b.item.ordinal)
    .map(({ item, turn, run }): Entry => {
      if (item.type === "user_message" || item.type === "assistant_message") {
        const length = Array.from(item.text).length;
        const message: Entry = {
          turn,
          type: item.type === "user_message" ? "user" : "assistant",
          length,
        };
        if (turn < firstTextTurn) return message;
        const { text, cut } = scrubFeedbackText(item.text, input.sensitive, MAX_TEXT_CHARS);
        if (cut) truncated = true;
        return { ...message, text };
      }
      const started = item.startedAt;
      const completed = item.completedAt;
      return {
        turn,
        type: "tool",
        tool: toolName(item, input.t3Tools, NAMES_BUILT_IN_TOOLS.has(input.driverOf(run) ?? "")),
        outcome: outcome(item),
        ...(started !== null && completed !== null
          ? {
              durationMs: Math.max(
                0,
                DateTime.toEpochMillis(completed) - DateTime.toEpochMillis(started),
              ),
            }
          : {}),
      };
    });

  // Tool calls go first, oldest first, so the messages of every turn stay.
  let kept = entries;
  if (kept.length > MAX_ENTRIES) {
    truncated = true;
    const excess = kept.length - MAX_ENTRIES;
    let toolCount = 0;
    for (const entry of kept) {
      if (entry.type === "tool") toolCount += 1;
    }
    let dropTools = Math.min(excess, toolCount);
    let dropNonTools = excess - dropTools;
    const next: Entry[] = [];
    for (const entry of kept) {
      if (entry.type === "tool") {
        if (dropTools > 0) {
          dropTools -= 1;
          continue;
        }
      } else if (dropNonTools > 0) {
        dropNonTools -= 1;
        continue;
      }
      next.push(entry);
    }
    kept = next;
  }

  const textCountByTurn = new Map<number, number>();
  const entryBytes = new Array<number>(kept.length);
  let entriesTotalBytes = 0;
  for (let i = 0; i < kept.length; i += 1) {
    const entry = kept[i]!;
    if (entry.text !== undefined) {
      textCountByTurn.set(entry.turn, (textCountByTurn.get(entry.turn) ?? 0) + 1);
    }
    const size = Buffer.byteLength(JSON.stringify(entry));
    entryBytes[i] = size;
    entriesTotalBytes += size;
  }
  const traceBytes = (activeCount: number) =>
    bytes({
      turns: runs.length,
      textTurns: textCountByTurn.size,
      truncated,
      entries: [],
    }) +
    entriesTotalBytes +
    (activeCount > 1 ? activeCount - 1 : 0);

  let head = 0;
  let nextTextIndex = 0;
  while (traceBytes(kept.length - head) > FEEDBACK_TRACE_MAX_BYTES) {
    truncated = true;
    if (nextTextIndex < head) nextTextIndex = head;
    while (nextTextIndex < kept.length && kept[nextTextIndex]!.text === undefined) {
      nextTextIndex += 1;
    }
    if (nextTextIndex === kept.length) {
      if (head >= kept.length) break;
      entriesTotalBytes -= entryBytes[head]!;
      head += 1;
    } else {
      const { text: _dropped, ...rest } = kept[nextTextIndex]!;
      kept[nextTextIndex] = rest;
      const prevSize = entryBytes[nextTextIndex]!;
      const nextSize = Buffer.byteLength(JSON.stringify(rest));
      entryBytes[nextTextIndex] = nextSize;
      entriesTotalBytes += nextSize - prevSize;
      const remaining = (textCountByTurn.get(rest.turn) ?? 1) - 1;
      if (remaining <= 0) textCountByTurn.delete(rest.turn);
      else textCountByTurn.set(rest.turn, remaining);
      nextTextIndex += 1;
    }
  }
  const finalEntries = head === 0 ? kept : kept.slice(head);
  return {
    turns: runs.length,
    textTurns: textCountByTurn.size,
    truncated,
    entries: finalEntries,
  };
};
