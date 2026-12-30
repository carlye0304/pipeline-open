import {
  createNativeReviewDiffAdapter,
  NATIVE_REVIEW_DIFF_CONTENT_WIDTH,
  opaqueNativeHexColor,
  type BuildNativeReviewDiffDataInput as SharedBuildNativeReviewDiffDataInput,
  type NativeReviewDiffCommentTarget,
  type NativeReviewDiffData,
} from "@t3tools/client-runtime/native-review-diff-adapter";
import type {
  NativeReviewDiffRow,
  NativeReviewDiffTheme,
} from "@t3tools/client-runtime/native-review-diff-types";
import { quoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import {
  getMobileTerminalTheme,
  type TerminalAppearanceScheme,
} from "@t3tools/shared/mobileTerminalTheme";
import { isFileReviewSectionId } from "@t3tools/shared/reviewCommentFormat";
import { mSource, msg } from "gt-react-native";

import type { ResolvedMobileCodeSurface } from "../../lib/appearancePreferences";
import { type MobileThemeId, type MobileThemeVariables } from "../../lib/mobileTheme";
import type { ReviewInlineComment } from "./reviewCommentSelection";
import { getReviewFilePreviewState } from "./reviewModel";
import { computeWordAltDiffRanges } from "./reviewWordDiffs";

export {
  NATIVE_REVIEW_DIFF_CONTENT_WIDTH,
  type NativeReviewDiffCommentTarget,
  type NativeReviewDiffData,
};

type NoticeText = (message: string) => string;

export type BuildNativeReviewDiffDataInput = SharedBuildNativeReviewDiffDataInput<
  NoticeText,
  ReviewInlineComment
>;

const TRUNCATED_FILE_NOTICE = msg("This diff is too large to show in full.");
// Git's a/, b/ (maybe quoted) or /dev/null paths, or a `diff -u` timestamp after a tab.
const LONE_FILE_HEADER =
  /^(--- "?a\/|\+\+\+ "?b\/|(---|\+\+\+) (\/dev\/null(\t|$)|[^\t]+\t\d{4}-\d\d-\d\d \d\d:\d\d:\d\d))/;

export function buildNativeReviewSnippetRows(
  comment: Pick<ReviewInlineComment, "id" | "diff" | "fenceLanguage"> & {
    readonly sectionId?: string;
  },
): NativeReviewDiffRow[] {
  if (
    (comment.sectionId && isFileReviewSectionId(comment.sectionId)) ||
    (comment.fenceLanguage ?? "diff") !== "diff" ||
    !comment.diff.trim()
  ) {
    return [];
  }
  const lines = comment.diff.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  // A file header is a `--- ` line followed by `+++ `, or one shaped like a header on its own.
  // Any other `--- ` or `+++ ` line is a changed `-- ` or `++ ` line.
  const isFileHeader = (line: string, index: number) =>
    LONE_FILE_HEADER.test(line) ||
    (line.startsWith("--- ") && lines[index + 1]?.startsWith("+++ "));
  if (lines.some((line, index) => !/^[ +-]/.test(line) || isFileHeader(line, index))) return [];
  return lines.map((line, index) => ({
    kind: "line",
    id: `${comment.id}:snippet:${index}`,
    content: line.slice(1),
    change: line[0] === "+" ? "add" : line[0] === "-" ? "delete" : "context",
    oldLineNumber: null,
    newLineNumber: null,
  }));
}

export function reviewCommentDiffText(diff: string): string {
  return diff.trimStart().replace(/\n+$/, "");
}

export function buildReviewCommentPatch(comment: ReviewInlineComment): string {
  if (isFileReviewSectionId(comment.sectionId) || (comment.fenceLanguage ?? "diff") !== "diff") {
    return "";
  }
  if (!comment.diff.trim()) return "";
  const diff = reviewCommentDiffText(comment.diff);
  if (diff.startsWith("diff --git ")) return diff;

  const normalizedPath = comment.filePath.replaceAll("\\", "/");
  const oldPath = quoteGitPatchPath(`a/${normalizedPath}`);
  const newPath = quoteGitPatchPath(`b/${normalizedPath}`);
  return [`diff --git ${oldPath} ${newPath}`, `--- ${oldPath}`, `+++ ${newPath}`, diff].join("\n");
}

export function createNativeReviewDiffStyle(
  codeSurface: ResolvedMobileCodeSurface,
  wordWrap: boolean,
  fonts: { readonly code: string; readonly ui: string; readonly uiBold: string },
) {
  return {
    wordWrap,
    codeFontFamily: fonts.code,
    uiFontFamily: fonts.ui,
    uiBoldFontFamily: fonts.uiBold,
    rowHeight: codeSurface.rowHeight,
    contentWidth: NATIVE_REVIEW_DIFF_CONTENT_WIDTH,
    changeBarWidth: 4,
    gutterWidth: codeSurface.gutterWidth,
    codePadding: codeSurface.codePadding,
    textVerticalInset: codeSurface.textVerticalInset,
    fileHeaderHeight: 56,
    fileHeaderHorizontalMargin: 8,
    fileHeaderVerticalMargin: 6,
    fileHeaderCornerRadius: 10,
    fileHeaderHorizontalPadding: 10,
    fileHeaderPathRightPadding: 118,
    fileHeaderCountColumnWidth: 38,
    fileHeaderCountGap: 5,
    codeFontSize: codeSurface.fontSize,
    codeFontWeight: "regular",
    lineNumberFontSize: codeSurface.lineNumberFontSize,
    lineNumberFontWeight: "regular",
    hunkFontSize: 11,
    hunkFontWeight: "medium",
    fileHeaderFontSize: 11,
    fileHeaderFontWeight: "semibold",
    fileHeaderMetaFontSize: 10,
    fileHeaderMetaFontWeight: "semibold",
    fileHeaderSubtextFontSize: 11,
    fileHeaderSubtextFontWeight: "medium",
    fileHeaderStatusFontSize: 9,
    fileHeaderStatusFontWeight: "bold",
  } as const;
}

export function createNativeReviewDiffTheme(
  scheme: TerminalAppearanceScheme,
  themeId: MobileThemeId,
  appTheme: MobileThemeVariables,
): NativeReviewDiffTheme {
  const terminalTheme = getMobileTerminalTheme(themeId, scheme);
  const [, terminalRed] = terminalTheme.palette;
  // Swift and Android disagree on alpha-byte order; flatten to shared opaque #RRGGBB.
  const screen = opaqueNativeHexColor(
    appTheme["--color-screen"],
    scheme === "dark" ? "#000000" : "#ffffff",
  );
  const background = opaqueNativeHexColor(appTheme["--color-md-code-bg"], screen);
  const nativeColor = (color: string) => opaqueNativeHexColor(color, background);

  return {
    background,
    text: nativeColor(appTheme["--color-md-code-text"]),
    mutedText: nativeColor(appTheme["--color-foreground-muted"]),
    headerBackground: background,
    border: nativeColor(appTheme["--color-border"]),
    hunkBackground: nativeColor(appTheme["--color-subtle-strong"]),
    hunkText: nativeColor(appTheme["--color-foreground"]),
    addBackground: scheme === "dark" ? "#0d2f28" : "#e5f8f5",
    deleteBackground: scheme === "dark" ? "#391415" : "#ffe6e7",
    addBar: "#00cab1",
    deleteBar: terminalRed ?? "#ff2e3f",
    addText: scheme === "dark" ? "#5ECC71" : "#199F43",
    deleteText: scheme === "dark" ? "#FF6762" : "#D52C36",
    warningText: nativeColor(appTheme["--color-warning-foreground"]),
    warningBackground: nativeColor(appTheme["--color-warning"]),
  };
}

export const { buildNativeReviewDiffData, getCachedNativeReviewDiffData } =
  createNativeReviewDiffAdapter<NoticeText, ReviewInlineComment>({
    defaultResolve: mSource,
    getReviewFilePreviewState,
    computeWordAltDiffRanges,
    messages: {
      truncatedFileNotice: (m) => m(TRUNCATED_FILE_NOTICE),
      nonTextNotice: (m) => m(msg("Unsupported format. Diff contents are not available.")),
      renameNotice: (m) => m(msg("This file was renamed without modifications.")),
      noNewlineBothNotice: (m) => m(msg("Old and new files have no newline at end of file.")),
      noNewlineNewNotice: (m) => m(msg("New file has no newline at end of file.")),
      noNewlineOldNotice: (m) => m(msg("Old file has no newline at end of file.")),
    },
  });
