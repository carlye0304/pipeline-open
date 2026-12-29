import { cutLineNoteStart } from "@t3tools/shared/diffCutLines";
import { diffChangeMarker, findDiffExcerptInRows } from "@t3tools/shared/diffExcerpt";
import * as Arr from "effect/Array";
import * as Function from "effect/Function";

import { resolveHighlightLanguage } from "./highlightLanguage.ts";
import type {
  ReviewFilePreviewState,
  ReviewParsedDiff,
  ReviewRenderableFile,
  ReviewRenderableLineRow,
} from "./mobileReviewModel.ts";
import type {
  NativeReviewDiffFile,
  NativeReviewDiffRow,
  NativeReviewDiffWordDiffRange,
} from "./nativeReviewDiffTypes.ts";
import { wordDiffCannotStayWithinCoverage } from "./wordDiffCoverage.ts";

export interface ReviewInlineCommentSummary {
  readonly id: string;
  readonly sectionId: string;
  readonly sectionTitle: string;
  readonly filePath: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly rangeLabel: string;
  readonly text: string;
  readonly diff: string;
}

export interface NativeReviewDiffData {
  readonly rows: ReadonlyArray<NativeReviewDiffRow>;
  readonly files: ReadonlyArray<NativeReviewDiffFile>;
  readonly commentTargetsByRowId: ReadonlyMap<string, NativeReviewDiffCommentTarget>;
  readonly rowIdByCommentLineId: ReadonlyMap<string, string>;
  readonly additions: number;
  readonly deletions: number;
}

export interface NativeReviewDiffCommentTarget {
  readonly filePath: string;
  readonly lines: ReadonlyArray<ReviewRenderableLineRow>;
  readonly lineIndex: number;
}

export interface BuildNativeReviewDiffDataInput<
  Resolve,
  Comment extends ReviewInlineCommentSummary = ReviewInlineCommentSummary,
> {
  readonly resolve?: Resolve;
  readonly locale?: string;
  readonly parsedDiff: ReviewParsedDiff;
  readonly comments?: ReadonlyArray<Comment>;
}

export interface NativeReviewDiffAdapterMessages<Resolve> {
  readonly truncatedFileNotice: (resolve: Resolve) => string;
  readonly nonTextNotice: (resolve: Resolve) => string;
  readonly renameNotice: (resolve: Resolve) => string;
  readonly noNewlineBothNotice: (resolve: Resolve) => string;
  readonly noNewlineNewNotice: (resolve: Resolve) => string;
  readonly noNewlineOldNotice: (resolve: Resolve) => string;
}

const NATIVE_REVIEW_MAX_WORD_DIFF_RANGE_COUNT = 4;
const NATIVE_REVIEW_MAX_WORD_DIFF_COVERAGE = 0.45;
// Keep eager word matching within the old 2,000-row budget while retaining more rendered rows.
const NATIVE_REVIEW_MAX_WORD_DIFF_COMPARISONS = 1_000;
// Bound the rows serialized to the native heap before mapping and word matching.
const NATIVE_REVIEW_MAX_FILE_ROWS = 100_000;
const NATIVE_HEX_COLOR = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i;
const NATIVE_RGBA_COLOR =
  /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/;
export const NATIVE_REVIEW_DIFF_CONTENT_WIDTH = 2_800;

export function opaqueNativeHexColor(color: string, background: string): string {
  const hex = NATIVE_HEX_COLOR.exec(color);
  if (hex && !hex[4]) return color;

  const rgba = NATIVE_RGBA_COLOR.exec(color);
  const backgroundHex = NATIVE_HEX_COLOR.exec(background);
  if ((!hex && !rgba) || !backgroundHex) return background;

  const alpha = hex
    ? Number.parseInt(hex[4] ?? "ff", 16) / 255
    : rgba?.[4] === undefined
      ? 1
      : Math.min(1, Math.max(0, Number(rgba[4])));
  const channels = [1, 2, 3].map((index) => {
    const foreground = hex ? Number.parseInt(hex[index] ?? "0", 16) : Number(rgba?.[index]);
    const behind = Number.parseInt(backgroundHex[index] ?? "0", 16);
    return Math.round(foreground * alpha + behind * (1 - alpha));
  });
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

interface CachedNativeReviewDiffData {
  readonly locale: string | undefined;
  readonly prepared: PreparedNativeReviewDiffData;
  readonly commentsKey: string;
  readonly data: NativeReviewDiffData;
}

interface PreparedNativeReviewFileRows {
  readonly locale: string | undefined;
  readonly fileId: string;
  readonly filePath: string;
  /** One diff marker per source line, to match a note's excerpt against. */
  readonly changeMarkers: string;
  readonly lines: ReadonlyArray<ReviewRenderableLineRow>;
  /** The whole file, so comment matches are shared with draft relocation. */
  readonly sourceRows: ReviewRenderableFile["rows"];
  readonly rows: ReadonlyArray<NativeReviewDiffRow>;
  readonly commentTargetsByRowId: ReadonlyMap<string, NativeReviewDiffCommentTarget>;
  readonly rowIdByCommentLineId: ReadonlyMap<string, string>;
  commentedRows: {
    readonly commentsKey: string;
    readonly rows: ReadonlyArray<NativeReviewDiffRow>;
  } | null;
}

interface PreparedNativeReviewDiffData extends Omit<NativeReviewDiffData, "rows"> {
  readonly fileRows: ReadonlyArray<PreparedNativeReviewFileRows>;
}

function buildReviewCommentsCacheKey(comments: ReadonlyArray<ReviewInlineCommentSummary>): string {
  if (comments.length === 0) return "none";
  return JSON.stringify(
    comments.map((comment) => [
      comment.id,
      comment.sectionId,
      comment.sectionTitle,
      comment.filePath,
      comment.startIndex,
      comment.endIndex,
      comment.rangeLabel,
      comment.text,
      comment.diff,
    ]),
  );
}

function mapChangeType(file: ReviewRenderableFile): NonNullable<NativeReviewDiffRow["changeType"]> {
  switch (file.changeType) {
    case "change":
      return "modified";
    case "new":
    case "deleted":
    case "rename-pure":
    case "rename-changed":
      return file.changeType;
    default:
      return "modified";
  }
}

function createNoticeRow(fileId: string, suffix: string, text: string): NativeReviewDiffRow {
  return {
    kind: "notice",
    id: `${fileId}:notice:${suffix}`,
    fileId,
    text,
  };
}

function trimWordDiffRanges(
  content: string,
  ranges: NonNullable<NativeReviewDiffRow["wordDiffRanges"]>,
): NonNullable<NativeReviewDiffRow["wordDiffRanges"]> {
  return Function.pipe(
    ranges,
    Arr.flatMap((range) => {
      let start = Math.max(0, range.start);
      let end = Math.min(content.length, range.end);

      while (start < end && /\s/.test(content[start] ?? "")) start += 1;
      while (end > start && /\s/.test(content[end - 1] ?? "")) end -= 1;

      return end > start ? [{ start, end }] : [];
    }),
  );
}

function nonWhitespaceLength(value: string) {
  return value.replace(/\s/g, "").length;
}

function shouldUseWordDiffRanges(
  content: string,
  ranges: NonNullable<NativeReviewDiffRow["wordDiffRanges"]>,
) {
  if (ranges.length === 0 || ranges.length > NATIVE_REVIEW_MAX_WORD_DIFF_RANGE_COUNT) {
    return false;
  }

  const meaningfulLength = nonWhitespaceLength(content);
  if (meaningfulLength === 0) return false;

  const highlightedLength = ranges.reduce(
    (total, range) => total + nonWhitespaceLength(content.slice(range.start, range.end)),
    0,
  );
  return highlightedLength / meaningfulLength <= NATIVE_REVIEW_MAX_WORD_DIFF_COVERAGE;
}

function mapLineRow(
  file: ReviewRenderableFile,
  row: ReviewRenderableLineRow,
  rowIndex: number,
): NativeReviewDiffRow {
  const noteStart = cutLineNoteStart(row.content);
  return {
    kind: "line",
    id: `${file.id}:line:${rowIndex}:${row.id}`,
    fileId: file.id,
    content: row.content,
    change: row.change,
    oldLineNumber: row.oldLineNumber,
    newLineNumber: row.newLineNumber,
    ...(noteStart === null ? {} : { noteStart }),
  };
}

function insertFileComments(
  file: PreparedNativeReviewFileRows,
  comments: ReadonlyArray<ReviewInlineCommentSummary>,
): ReadonlyArray<NativeReviewDiffRow> {
  if (comments.length === 0) {
    file.commentedRows = null;
    return file.rows;
  }
  const commentsKey = buildReviewCommentsCacheKey(comments);
  if (file.commentedRows?.commentsKey === commentsKey) {
    return file.commentedRows.rows;
  }

  const commentsByEndIndex = new Map<number, ReviewInlineCommentSummary[]>();
  for (const comment of comments) {
    // A refresh can move the quoted lines; follow them before trusting the stored indices.
    const found =
      findDiffExcerptInRows(
        file.sourceRows,
        comment.diff,
        comment.startIndex,
        comment.endIndex - comment.startIndex + 1,
      ).found ?? comment;
    if (found.startIndex >= file.lines.length) continue;
    const endIndex = Math.min(found.endIndex, file.lines.length - 1);
    if (endIndex < 0) continue;
    const existing = commentsByEndIndex.get(endIndex);
    if (existing) existing.push(comment);
    else commentsByEndIndex.set(endIndex, [comment]);
  }
  const rows: NativeReviewDiffRow[] = [];
  let lineIndex = 0;
  for (const row of file.rows) {
    rows.push(row);
    if (row.kind !== "line") continue;
    for (const comment of commentsByEndIndex.get(lineIndex) ?? []) {
      rows.push({
        kind: "comment",
        id: comment.id,
        fileId: file.fileId,
        filePath: file.filePath,
        commentText: comment.text,
        commentRangeLabel: comment.rangeLabel,
        commentSectionTitle: comment.sectionTitle,
      });
    }
    lineIndex += 1;
  }
  file.commentedRows = { commentsKey, rows };
  return rows;
}

/**
 * A git type change (file to symlink) emits two blocks for one path. The note's excerpt keeps
 * the +/- side it was written on, so it goes to the one block whose rows still start that way.
 * Prefix match: the block may have lost trailing rows since. Otherwise it shows once, on the
 * first block long enough to hold it.
 */
function pickCommentedFile(
  files: ReadonlyArray<PreparedNativeReviewFileRows>,
  comment: ReviewInlineCommentSummary,
): PreparedNativeReviewFileRows {
  const sides = Array.from(comment.diff.matchAll(/^[ +-]/gm), (match) => match[0]).join("");
  const matches = files.filter((file) => {
    const prefix = file.changeMarkers.slice(comment.startIndex, comment.endIndex + 1);
    return prefix.length > 0 && sides.startsWith(prefix);
  });
  if (matches.length === 1) return matches[0]!;
  return files.find((file) => file.lines.length > comment.startIndex) ?? files[0]!;
}

function buildCommentedNativeReviewDiffData(
  prepared: PreparedNativeReviewDiffData,
  comments: ReadonlyArray<ReviewInlineCommentSummary>,
): NativeReviewDiffData {
  const filesByPath = new Map<string, PreparedNativeReviewFileRows[]>();
  for (const file of comments.length > 0 ? prepared.fileRows : []) {
    const existing = filesByPath.get(file.filePath);
    if (existing) existing.push(file);
    else filesByPath.set(file.filePath, [file]);
  }
  const commentsByFile = new Map<PreparedNativeReviewFileRows, ReviewInlineCommentSummary[]>();
  for (const comment of comments) {
    const files = filesByPath.get(comment.filePath);
    if (!files) continue;
    const file = files.length === 1 ? files[0]! : pickCommentedFile(files, comment);
    const existing = commentsByFile.get(file);
    if (existing) existing.push(comment);
    else commentsByFile.set(file, [comment]);
  }
  return {
    rows: Arr.flatMap(prepared.fileRows, (file) =>
      insertFileComments(file, commentsByFile.get(file) ?? []),
    ),
    files: prepared.files,
    commentTargetsByRowId: prepared.commentTargetsByRowId,
    rowIdByCommentLineId: prepared.rowIdByCommentLineId,
    additions: prepared.additions,
    deletions: prepared.deletions,
  };
}

export function createNativeReviewDiffAdapter<
  Resolve,
  Comment extends ReviewInlineCommentSummary = ReviewInlineCommentSummary,
>(options: {
  readonly defaultResolve: Resolve;
  readonly getReviewFilePreviewState: (file: ReviewRenderableFile) => ReviewFilePreviewState;
  readonly computeWordAltDiffRanges: (input: {
    readonly deletionLine: string;
    readonly additionLine: string;
  }) => {
    readonly deletion: ReadonlyArray<NativeReviewDiffWordDiffRange>;
    readonly addition: ReadonlyArray<NativeReviewDiffWordDiffRange>;
  };
  readonly messages: NativeReviewDiffAdapterMessages<Resolve>;
}) {
  const nativeReviewDiffDataCache = new WeakMap<ReviewParsedDiff, CachedNativeReviewDiffData>();
  const nativeReviewFileRowsCache = new WeakMap<
    ReviewRenderableFile,
    PreparedNativeReviewFileRows
  >();

  function noticeRowsForFile(
    file: ReviewRenderableFile,
    resolve: Resolve,
  ): ReadonlyArray<NativeReviewDiffRow> {
    if (file.notice) {
      return [
        {
          ...createNoticeRow(file.id, "loading", file.notice),
          ...(file.noticeTone === undefined ? {} : { tone: file.noticeTone }),
          ...(file.noticeActionable ? { actionable: true } : {}),
        },
      ];
    }
    if (file.rows.length > 0) return [];

    const previewState = options.getReviewFilePreviewState(file);
    if (previewState.kind === "suppressed" && previewState.reason === "non-text") {
      return [createNoticeRow(file.id, "non-text", options.messages.nonTextNotice(resolve))];
    }

    if (file.changeType === "rename-pure") {
      return [createNoticeRow(file.id, "rename", options.messages.renameNotice(resolve))];
    }

    return [];
  }

  function addNativeWordDiffRanges(
    rows: ReadonlyArray<NativeReviewDiffRow>,
    lineRows: ReadonlyArray<ReviewRenderableLineRow>,
  ): ReadonlyArray<NativeReviewDiffRow> {
    const nextRows = [...rows];
    const addedRowIndexes = new Map<number, number>();
    const pairs: Array<{ deletionRowIndex: number; additionTokenIndex: number }> = [];
    let lineIndex = 0;

    // Pierre can split adjacent change blocks to align similar lines. Keep those pairings.
    rows.forEach((row, rowIndex) => {
      if (row.kind !== "line") return;
      const source = lineRows[lineIndex++];
      if (source?.change === "add" && source.additionTokenIndex !== null) {
        addedRowIndexes.set(source.additionTokenIndex, rowIndex);
      } else if (source?.change === "delete" && source.comparison?.change === "add") {
        pairs.push({
          deletionRowIndex: rowIndex,
          additionTokenIndex: source.comparison.tokenIndex,
        });
      }
    });

    let comparisonCount = 0;
    for (const { deletionRowIndex, additionTokenIndex } of pairs) {
      if (comparisonCount >= NATIVE_REVIEW_MAX_WORD_DIFF_COMPARISONS) break;
      const addedRowIndex = addedRowIndexes.get(additionTokenIndex);
      if (addedRowIndex === undefined) continue;
      const deletedRow = nextRows[deletionRowIndex];
      const addedRow = nextRows[addedRowIndex];
      if (!deletedRow?.content || !addedRow?.content) continue;

      comparisonCount += 1;
      if (
        wordDiffCannotStayWithinCoverage(
          deletedRow.content,
          addedRow.content,
          NATIVE_REVIEW_MAX_WORD_DIFF_COVERAGE,
        )
      ) {
        continue;
      }
      const ranges = options.computeWordAltDiffRanges({
        deletionLine: deletedRow.content,
        additionLine: addedRow.content,
      });
      const deletionRanges = trimWordDiffRanges(deletedRow.content, ranges.deletion);
      const additionRanges = trimWordDiffRanges(addedRow.content, ranges.addition);

      if (shouldUseWordDiffRanges(deletedRow.content, deletionRanges)) {
        nextRows[deletionRowIndex] = { ...deletedRow, wordDiffRanges: deletionRanges };
      }
      if (shouldUseWordDiffRanges(addedRow.content, additionRanges)) {
        nextRows[addedRowIndex] = { ...addedRow, wordDiffRanges: additionRanges };
      }
    }

    return nextRows;
  }

  function prepareFileRows(
    file: ReviewRenderableFile,
    resolve: Resolve,
    locale: string | undefined,
  ): PreparedNativeReviewFileRows {
    const cached = nativeReviewFileRowsCache.get(file);
    if (cached && cached.locale === locale) return cached;
    const commentTargetsByRowId = new Map<string, NativeReviewDiffCommentTarget>();
    const rowIdByCommentLineId = new Map<string, string>();
    const rows: NativeReviewDiffRow[] = [
      {
        kind: "file",
        id: `${file.id}:header`,
        fileId: file.id,
        filePath: file.path,
        previousPath: file.previousPath,
        changeType: mapChangeType(file),
        additions: file.additions,
        deletions: file.deletions,
      },
    ];

    const sourceRows =
      file.rows.length > NATIVE_REVIEW_MAX_FILE_ROWS
        ? file.rows.slice(0, NATIVE_REVIEW_MAX_FILE_ROWS)
        : file.rows;
    const lineRows = sourceRows.filter(
      (row): row is ReviewRenderableLineRow => row.kind === "line",
    );
    let lineIndex = 0;
    sourceRows.forEach((row, rowIndex) => {
      if (row.kind === "hunk") {
        rows.push({
          kind: "hunk",
          id: `${file.id}:hunk:${rowIndex}:${row.id}`,
          fileId: file.id,
          text: row.context ? `${row.header} ${row.context}` : row.header,
        });
        return;
      }

      const nativeRow = mapLineRow(file, row, rowIndex);
      rows.push(nativeRow);
      rowIdByCommentLineId.set(row.id, nativeRow.id);
      commentTargetsByRowId.set(nativeRow.id, {
        filePath: file.path,
        lines: lineRows,
        lineIndex,
      });
      lineIndex += 1;
    });

    if (sourceRows !== file.rows) {
      rows.push(
        createNoticeRow(file.id, "truncated", options.messages.truncatedFileNotice(resolve)),
      );
    }
    rows.push(...noticeRowsForFile(file, resolve));
    if (file.noEOFCRAdditions || file.noEOFCRDeletions) {
      const text = file.noEOFCRAdditions
        ? file.noEOFCRDeletions
          ? options.messages.noNewlineBothNotice(resolve)
          : options.messages.noNewlineNewNotice(resolve)
        : options.messages.noNewlineOldNotice(resolve);
      rows.push(createNoticeRow(file.id, "eof", text));
    }
    const prepared: PreparedNativeReviewFileRows = {
      locale,
      fileId: file.id,
      filePath: file.path,
      changeMarkers: lineRows.map((line) => diffChangeMarker(line.change)).join(""),
      lines: lineRows,
      sourceRows: file.rows,
      // Pair source lines before inserting comments so comment rows cannot affect matching.
      rows: addNativeWordDiffRanges(rows, lineRows),
      commentTargetsByRowId,
      rowIdByCommentLineId,
      commentedRows: null,
    };
    nativeReviewFileRowsCache.set(file, prepared);
    return prepared;
  }

  function prepareNativeReviewDiffData(
    parsedDiff: ReviewParsedDiff,
    resolve: Resolve,
    locale: string | undefined,
  ): PreparedNativeReviewDiffData {
    if (parsedDiff.kind !== "files") {
      return {
        fileRows: [],
        files: [],
        commentTargetsByRowId: new Map(),
        rowIdByCommentLineId: new Map(),
        additions: 0,
        deletions: 0,
      };
    }

    const files = parsedDiff.files.map<NativeReviewDiffFile>((file) => ({
      id: file.id,
      path: file.path,
      language: resolveHighlightLanguage({ language: file.languageHint, path: file.path }),
      additions: file.additions,
      deletions: file.deletions,
    }));
    const commentTargetsByRowId = new Map<string, NativeReviewDiffCommentTarget>();
    const rowIdByCommentLineId = new Map<string, string>();
    const fileRows = parsedDiff.files.map((file) => prepareFileRows(file, resolve, locale));
    for (const file of fileRows) {
      for (const [rowId, target] of file.commentTargetsByRowId) {
        commentTargetsByRowId.set(rowId, target);
      }
      for (const [lineId, rowId] of file.rowIdByCommentLineId) {
        rowIdByCommentLineId.set(lineId, rowId);
      }
    }

    return {
      fileRows,
      files,
      commentTargetsByRowId,
      rowIdByCommentLineId,
      additions: parsedDiff.additions,
      deletions: parsedDiff.deletions,
    };
  }

  function buildNativeReviewDiffData(
    input: ReviewParsedDiff | BuildNativeReviewDiffDataInput<Resolve, Comment>,
  ): NativeReviewDiffData {
    const {
      parsedDiff,
      comments = [],
      resolve = options.defaultResolve,
      locale,
    } = "parsedDiff" in input ? input : { parsedDiff: input };
    return buildCommentedNativeReviewDiffData(
      prepareNativeReviewDiffData(parsedDiff, resolve, locale),
      comments,
    );
  }

  function getCachedNativeReviewDiffData(
    input: BuildNativeReviewDiffDataInput<Resolve, Comment>,
  ): NativeReviewDiffData {
    const comments = input.comments ?? [];
    const commentsKey = buildReviewCommentsCacheKey(comments);
    const previous = nativeReviewDiffDataCache.get(input.parsedDiff);
    const cached = previous?.locale === input.locale ? previous : undefined;
    if (cached?.commentsKey === commentsKey) return cached.data;

    const prepared =
      cached?.prepared ??
      prepareNativeReviewDiffData(
        input.parsedDiff,
        input.resolve ?? options.defaultResolve,
        input.locale,
      );
    const data = buildCommentedNativeReviewDiffData(prepared, comments);
    nativeReviewDiffDataCache.set(input.parsedDiff, {
      prepared,
      commentsKey,
      data,
      locale: input.locale,
    });
    return data;
  }

  return {
    buildNativeReviewDiffData,
    getCachedNativeReviewDiffData,
  };
}
