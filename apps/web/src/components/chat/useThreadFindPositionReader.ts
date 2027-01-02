import { useMessages } from "gt-react";
import { useLayoutEffect } from "react";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import type { TimelineEntry } from "../../session-logic";
import {
  timelineTurnFoldRunIdsByEntryId,
  type MessagesTimelineRow,
  type TimelineLatestRun,
} from "./MessagesTimeline.logic";
import type { ThreadFindPositionReader } from "./threadFind";
import { attachThreadFindTimeline } from "./threadFindStore";
import { readThreadFindPosition } from "./threadFindPosition";

/** Hands thread find how to read the find position of this timeline's viewport. */
export function useThreadFindPositionReader({
  threadKey,
  navigate,
  timelineViewportElement,
  findFoldRunIds,
  timelineEntries,
  latestRun,
  runningRunId,
  isWorking,
  runlessWorkActive,
  toolCallVisibility,
  foldBackgroundUpdates,
  rows,
  contentInsetEndAdjustment,
}: {
  readonly threadKey: string;
  readonly navigate: () => void;
  readonly timelineViewportElement: HTMLDivElement | null;
  readonly findFoldRunIds: ReadonlyMap<string, RunId> | null;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly latestRun: TimelineLatestRun | null;
  readonly runningRunId: RunId | null;
  readonly isWorking: boolean;
  readonly runlessWorkActive: boolean;
  readonly toolCallVisibility: ToolCallVisibility;
  readonly foldBackgroundUpdates: boolean;
  readonly rows: MessagesTimelineRow[];
  readonly contentInsetEndAdjustment: number;
}) {
  const m = useMessages();
  // Layout effect so a find opened right after a thread switch reads this viewport.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the timeline viewport's position reader to the thread find registry
  useLayoutEffect(() => {
    if (!timelineViewportElement) return;
    const read: ThreadFindPositionReader = (query) => {
      const foldRunIds =
        findFoldRunIds ??
        timelineTurnFoldRunIdsByEntryId(
          {
            timelineEntries,
            latestRun,
            runningRunId,
            isWorking,
            runlessWorkActive,
            toolCallVisibility,
            foldBackgroundUpdates,
          },
          m,
        );
      const entryById = new Map<
        string,
        { readonly entry: TimelineEntry; readonly index: number }
      >();
      const firstByTurnFoldRun = new Map<
        RunId,
        { readonly entry: TimelineEntry; readonly index: number }
      >();
      const firstByAttemptFold = new Map<
        string,
        { readonly entry: TimelineEntry; readonly index: number }
      >();
      for (let index = 0; index < timelineEntries.length; index += 1) {
        const entry = timelineEntries[index]!;
        entryById.set(entry.id, { entry, index });
        const eligible =
          entry.kind === "proposed-plan" ||
          (entry.kind === "message" && entry.message.role === "assistant");
        if (!eligible) continue;
        const turnFoldRunId = foldRunIds.get(entry.id);
        if (turnFoldRunId !== undefined && !firstByTurnFoldRun.has(turnFoldRunId)) {
          firstByTurnFoldRun.set(turnFoldRunId, { entry, index });
        }
        const entryRunId =
          entry.kind === "message" ? entry.message.runId : entry.proposedPlan.runId;
        const attemptId = entry.attempt?.id;
        if (entryRunId !== null && attemptId !== undefined) {
          const key = `${entryRunId}\0${attemptId}`;
          if (!firstByAttemptFold.has(key)) {
            firstByAttemptFold.set(key, { entry, index });
          }
        }
      }
      const rowIndexById = new Map<string, number>();
      for (let index = 0; index < rows.length; index += 1) {
        const id = rows[index]!.id;
        if (!rowIndexById.has(id)) rowIndexById.set(id, index);
      }
      return readThreadFindPosition(
        timelineViewportElement,
        query,
        (rowId) => {
          const startRowIndex = rowIndexById.get(rowId) ?? 0;
          // Folds keep some plans and replies visible below them, so the earliest entry wins.
          let folded: { readonly entry: TimelineEntry; readonly index: number } | undefined;
          for (let i = startRowIndex; i < rows.length; i += 1) {
            const row = rows[i]!;
            if (row.kind !== "turn-fold" && row.kind !== "attempt-fold") {
              const found = entryById.get(row.id);
              if (
                found &&
                (found.entry.kind === "message" ||
                  found.entry.kind === "sent-message" ||
                  found.entry.kind === "proposed-plan")
              ) {
                return folded && folded.index < found.index ? folded.entry.id : found.entry.id;
              }
              continue;
            }
            const found =
              row.kind === "turn-fold"
                ? firstByTurnFoldRun.get(row.runId)
                : firstByAttemptFold.get(`${row.runId}\0${row.attemptId}`);
            if (found && (!folded || found.index < folded.index)) folded = found;
          }
          return folded?.entry.id;
        },
        contentInsetEndAdjustment,
      );
    };
    return attachThreadFindTimeline({ threadKey, readPosition: read, navigate });
  }, [
    contentInsetEndAdjustment,
    m,
    findFoldRunIds,
    isWorking,
    navigate,
    threadKey,
    latestRun,
    rows,
    runlessWorkActive,
    runningRunId,
    timelineEntries,
    timelineViewportElement,
    toolCallVisibility,
    foldBackgroundUpdates,
  ]);
}
