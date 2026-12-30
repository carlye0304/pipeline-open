import {
  createNativeReviewDiffAdapter,
  NATIVE_REVIEW_DIFF_CONTENT_WIDTH,
  opaqueNativeHexColor,
  type BuildNativeReviewDiffDataInput as SharedBuildNativeReviewDiffDataInput,
  type NativeReviewDiffCommentTarget,
  type NativeReviewDiffData,
  type ReviewInlineCommentSummary,
} from "@t3tools/client-runtime/native-review-diff-adapter";
import type { NativeReviewDiffTheme } from "@t3tools/client-runtime/native-review-diff-types";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import {
  DEFAULT_CODE_FONT_SIZE,
  resolveCodeSurfaceMetrics,
} from "../../state/preferences.logic.ts";
import type { Theme } from "../../ui/theme.ts";
import { getReviewFilePreviewState } from "./reviewModel.ts";
import { computeWordAltDiffRanges } from "./reviewWordDiffs.ts";

export {
  NATIVE_REVIEW_DIFF_CONTENT_WIDTH,
  type NativeReviewDiffCommentTarget,
  type NativeReviewDiffData,
};

/** apps/mobile's draft review comment, reduced to what the rows show. */
export type ReviewInlineComment = ReviewInlineCommentSummary;

type NoticeText = typeof m<string>;

export type BuildNativeReviewDiffDataInput = SharedBuildNativeReviewDiffDataInput<
  NoticeText,
  ReviewInlineComment
>;

const TRUNCATED_FILE_NOTICE = msg("This diff is too large to show in full.");

export interface NativeReviewDiffTypography {
  readonly codeFontSize: number;
  readonly codeFontFamily: string;
  readonly uiFontFamily: string;
  readonly uiBoldFontFamily: string;
}

// apps/mobile's code surface, scaled by the user's code font size and font family preferences.
export function createNativeReviewDiffStyle(
  wordWrap: boolean,
  typography?: NativeReviewDiffTypography,
) {
  const metrics = resolveCodeSurfaceMetrics(typography?.codeFontSize ?? DEFAULT_CODE_FONT_SIZE);
  const codeFontFamily =
    typography?.codeFontFamily === "ui-monospace"
      ? "Menlo"
      : (typography?.codeFontFamily ?? "Menlo");
  return {
    wordWrap,
    codeFontFamily,
    uiFontFamily: typography?.uiFontFamily ?? "System",
    uiBoldFontFamily: typography?.uiBoldFontFamily ?? "System",
    rowHeight: metrics.rowHeight,
    contentWidth: NATIVE_REVIEW_DIFF_CONTENT_WIDTH,
    changeBarWidth: 4,
    gutterWidth: 40,
    codePadding: 10,
    textVerticalInset: 2,
    fileHeaderHeight: 56,
    fileHeaderHorizontalMargin: 8,
    fileHeaderVerticalMargin: 6,
    fileHeaderCornerRadius: 10,
    fileHeaderHorizontalPadding: 10,
    fileHeaderPathRightPadding: 118,
    fileHeaderCountColumnWidth: 38,
    fileHeaderCountGap: 5,
    codeFontSize: metrics.fontSize,
    codeFontWeight: "regular",
    lineNumberFontSize: metrics.lineNumberFontSize,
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
    emptyStateFontSize: 12,
    emptyStateFontWeight: "medium",
  } as const;
}

export const NATIVE_REVIEW_DIFF_ROW_HEIGHT = 20;

export function createNativeReviewDiffTheme(theme: Theme, dark: boolean): NativeReviewDiffTheme {
  const screen = opaqueNativeHexColor(theme.screen, dark ? "#000000" : "#ffffff");
  const background = opaqueNativeHexColor(theme.codeBackground, screen);
  const nativeColor = (color: string) => opaqueNativeHexColor(color, background);
  return {
    background,
    text: nativeColor(theme.foreground),
    mutedText: nativeColor(theme.secondary),
    headerBackground: background,
    border: nativeColor(theme.border),
    hunkBackground: nativeColor(theme.subtle),
    hunkText: nativeColor(theme.foreground),
    addBackground: dark ? "#0d2f28" : "#e5f8f5",
    deleteBackground: dark ? "#391415" : "#ffe6e7",
    addBar: "#00cab1",
    deleteBar: "#ff2e3f",
    addText: dark ? "#5ECC71" : "#199F43",
    deleteText: dark ? "#FF6762" : "#D52C36",
    warningText: nativeColor(theme.warningForeground),
    warningBackground: nativeColor(theme.warningBackground),
  };
}

export const { getCachedNativeReviewDiffData } = createNativeReviewDiffAdapter<
  NoticeText,
  ReviewInlineComment
>({
  defaultResolve: m,
  getReviewFilePreviewState,
  computeWordAltDiffRanges,
  messages: {
    truncatedFileNotice: (resolve) => resolve(TRUNCATED_FILE_NOTICE),
    nonTextNotice: (resolve) =>
      resolve(msg("Unsupported format. Diff contents are not available.")),
    renameNotice: (resolve) => resolve(msg("This file was renamed without modifications.")),
    noNewlineBothNotice: (resolve) =>
      resolve(msg("Old and new files have no newline at end of file.")),
    noNewlineNewNotice: (resolve) => resolve(msg("New file has no newline at end of file.")),
    noNewlineOldNotice: (resolve) => resolve(msg("Old file has no newline at end of file.")),
  },
});
