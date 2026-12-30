import type {
  PullRequestDiffSide,
  PullRequestReviewPosition,
  PullRequestReviewThread,
} from "@t3tools/contracts/pullRequest";

import type { NativeReviewDiffData } from "./nativeReviewDiffAdapter.ts";
import type { NativeReviewDiffRow } from "./nativeReviewDiffTypes.ts";
import type { PendingReviewComment } from "./pullRequestReviewDrafts.ts";

export function reviewPosition(row: NativeReviewDiffRow): PullRequestReviewPosition | null {
  if (row.kind !== "line") return null;
  if (row.change === "add" && row.newLineNumber)
    return { kind: "added", newLine: row.newLineNumber };
  if (row.change === "delete" && row.oldLineNumber)
    return { kind: "deleted", oldLine: row.oldLineNumber };
  if (row.oldLineNumber && row.newLineNumber)
    return {
      kind: "context",
      oldLine: row.oldLineNumber,
      newLine: row.newLineNumber,
      side: "right",
    };
  return null;
}

export function reviewPositionIsOldSide(position: PullRequestReviewPosition): boolean {
  return position.kind === "deleted" || (position.kind === "context" && position.side === "left");
}

function draftSide(position: PullRequestReviewPosition): PullRequestDiffSide {
  return reviewPositionIsOldSide(position) ? "left" : "right";
}

export function reviewPositionLine(position: PullRequestReviewPosition): number {
  if (position.kind === "deleted" || (position.kind === "context" && position.side === "left"))
    return position.oldLine;
  return position.newLine;
}

export interface PullRequestDiffCommentLabels {
  readonly discussionFallbackAuthor: string;
  readonly resolvedTag: string;
  readonly threadTapToOpen: (count: number) => string;
  readonly pendingReviewTapToEdit: string;
}

/** Puts the review threads and this head's draft comments under the lines they are on. */
export function annotatePullRequestDiffWithLabels(
  data: NativeReviewDiffData,
  threads: readonly PullRequestReviewThread[],
  drafts: readonly PendingReviewComment[],
  headSha: string | undefined,
  labels: PullRequestDiffCommentLabels,
): NativeReviewDiffData {
  if (threads.length === 0 && drafts.length === 0) return data;
  const liveThreads = threads.filter((thread) => !thread.isOutdated);
  const currentDrafts = drafts.filter((draft) => draft.headSha === headSha);
  const wanted = new Map<string, Record<PullRequestDiffSide, Set<number>>>();
  const want = (path: string, side: PullRequestDiffSide, line: number | null) => {
    let sides = wanted.get(path);
    if (!sides) {
      sides = { left: new Set(), right: new Set() };
      wanted.set(path, sides);
    }
    if (line !== null) sides[side].add(line);
  };
  for (const thread of liveThreads) want(thread.path, thread.side, thread.line);
  for (const draft of currentDrafts) {
    want(draft.path, draftSide(draft.position), reviewPositionLine(draft.position));
  }
  if (wanted.size === 0) return data;
  const anchors = new Map<string, NativeReviewDiffRow[]>();
  const firstByPath = new Map<string, NativeReviewDiffRow>();
  const lines = new Map<string, NativeReviewDiffRow>();
  const lineKey = (path: string, side: PullRequestDiffSide, line: number) =>
    `${side}:${line}:${path}`;
  const paths = new Map(data.files.map((file) => [file.id, file.path]));
  for (const row of data.rows) {
    const filePath = row.filePath ?? (row.fileId ? paths.get(row.fileId) : undefined);
    const sides = filePath ? wanted.get(filePath) : undefined;
    if (!filePath || !sides) continue;
    if (row.kind === "file") firstByPath.set(filePath, row);
    if (row.kind !== "line") continue;
    if (row.oldLineNumber && sides.left.has(row.oldLineNumber))
      lines.set(lineKey(filePath, "left", row.oldLineNumber), row);
    if (row.newLineNumber && sides.right.has(row.newLineNumber))
      lines.set(lineKey(filePath, "right", row.newLineNumber), row);
  }
  const attach = (
    anchor: NativeReviewDiffRow | undefined,
    filePath: string,
    id: string,
    body: string,
    label: string,
  ) => {
    if (!anchor) return;
    const rows = anchors.get(anchor.id) ?? [];
    rows.push({
      kind: "comment",
      id,
      ...(anchor.fileId ? { fileId: anchor.fileId } : {}),
      filePath,
      commentText: body,
      commentRangeLabel: label,
    });
    anchors.set(anchor.id, rows);
  };
  for (const thread of liveThreads) {
    const anchor =
      thread.line === null
        ? firstByPath.get(thread.path)
        : lines.get(lineKey(thread.path, thread.side, thread.line));
    const first = thread.comments[0];
    const count = thread.commentCount ?? thread.comments.length;
    attach(
      anchor,
      thread.path,
      `discussion:${thread.id}`,
      `${first?.author?.login ?? labels.discussionFallbackAuthor}${
        thread.isResolved ? ` · ${labels.resolvedTag}` : ""
      }\n${first?.body ?? ""}\n${labels.threadTapToOpen(count)}`,
      thread.line === null ? "file" : String(thread.line),
    );
  }
  for (const draft of currentDrafts) {
    const line = reviewPositionLine(draft.position);
    attach(
      lines.get(lineKey(draft.path, draftSide(draft.position), line)),
      draft.path,
      `draft:${draft.id}`,
      `${labels.pendingReviewTapToEdit}\n${draft.body}`,
      String(line),
    );
  }
  if (anchors.size === 0) return data;
  const rows: NativeReviewDiffRow[] = [];
  for (const row of data.rows) {
    rows.push(row);
    const comments = anchors.get(row.id);
    if (comments) rows.push(...comments);
  }
  return { ...data, rows };
}
