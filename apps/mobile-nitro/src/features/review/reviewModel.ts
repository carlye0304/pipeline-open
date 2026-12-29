import {
  createMobileReviewModel,
  filterReviewParsedDiffToFolder,
  getDefaultReviewSectionId,
  getReadyReviewCheckpoints,
  getReviewSectionIdForCheckpoint,
  resolveReviewSelectedSectionId,
  reviewDefaultSectionFor,
  reviewTurnDiffsBySectionId,
  type ReviewDefaultSection,
  type ReviewFilePreviewState,
  type ReviewGitSectionKind,
  type ReviewParsedDiff,
  type ReviewRenderableFile,
  type ReviewRenderableHunkRow,
  type ReviewRenderableLineRow,
  type ReviewRenderableRow,
  type ReviewRepositoryGroup,
  type ReviewSectionItem,
  type ReviewSectionKind,
} from "@t3tools/client-runtime/mobile-review-model";
import { createReviewDiffCache } from "@t3tools/client-runtime/review-diff-reuse";
import { msg, part, plural } from "gt-i18n";

import { clearWhenEnvironmentRemoved } from "../../connection/environmentOwnedData.ts";
import { m, type MessageResolver } from "../../i18n/messages.ts";

export {
  filterReviewParsedDiffToFolder,
  getDefaultReviewSectionId,
  getReadyReviewCheckpoints,
  getReviewSectionIdForCheckpoint,
  resolveReviewSelectedSectionId,
  reviewDefaultSectionFor,
  reviewTurnDiffsBySectionId,
  type ReviewDefaultSection,
  type ReviewFilePreviewState,
  type ReviewGitSectionKind,
  type ReviewParsedDiff,
  type ReviewRenderableFile,
  type ReviewRenderableHunkRow,
  type ReviewRenderableLineRow,
  type ReviewRenderableRow,
  type ReviewRepositoryGroup,
  type ReviewSectionItem,
  type ReviewSectionKind,
};

const GIT_PLACEHOLDER_TITLES = {
  "working-tree": msg({ context: "diff section: working tree" })`Uncommitted`,
  "branch-range": msg({ context: "diff section: branch changes" })`Changes`,
} as const satisfies Record<ReviewGitSectionKind, unknown>;
const UNCOMMITTED_SUBTITLE = msg("Staged, unstaged, and untracked files");

export const {
  getReviewFilePreviewState,
  buildReviewSectionItems,
  buildReviewParsedDiff,
  applyReviewDiffMetadata,
} = createMobileReviewModel<MessageResolver>(m, {
  gitPlaceholderTitle: (kind, resolve) => resolve(GIT_PLACEHOLDER_TITLES[kind]),
  uncommittedSubtitle: (resolve) => resolve(UNCOMMITTED_SUBTITLE),
  baseBranchUnavailable: (resolve) => resolve(msg("Base branch unavailable")),
  turnTitle: (count, resolve) => resolve(msg`Turn ${{ count }}`),
  diffStatus: (status, resolve) => resolve(msg`Diff ${{ status }}`),
  filesChanged: (count, resolve) =>
    resolve(
      msg`${plural({ count }, { one: part`${{ count }} file changed`, other: part`${{ count }} files changed` })}`,
    ),
  nonTextFileTitle: (resolve) => resolve(msg("Non-text file")),
  nonTextFileMessage: (resolve) =>
    resolve(msg("Diff preview is not available for this file format.")),
  largeDiffTitle: (resolve) => resolve(msg("Large diff")),
  largeDiffMessage: (resolve) => resolve(msg("Large diffs are not rendered by default.")),
  loadDiffAction: (resolve) => resolve(msg("Load diff")),
  truncatedExcerptNotice: (resolve) =>
    resolve(msg("Diff output hit the server size cap. Showing the available excerpt.")),
  truncatedRawReason: (resolve) =>
    resolve(
      msg("Diff was truncated before it could be parsed completely. Showing the raw excerpt."),
    ),
  unsupportedFormatReason: (resolve) => resolve(msg("Unsupported diff format. Showing raw patch.")),
  parseFailedReason: (resolve) => resolve(msg("Failed to parse patch. Showing raw patch.")),
  truncatedPreviewWithCountsNotice: (resolve) =>
    resolve(
      msg(
        "This preview exceeds the size limit. Changes shown are incomplete. Counts include all changes.",
      ),
    ),
  truncatedPreviewNotice: (resolve) =>
    resolve(msg("This preview exceeds the size limit. Changes shown are incomplete.")),
});

// Four previews at the server's 120,000 byte cap fit.
const keptDiffs = createReviewDiffCache<ReviewParsedDiff>({
  empty: { kind: "empty" },
  maxDiffs: 4,
  maxCharacters: 500_000,
});
clearWhenEnvironmentRemoved(() => keptDiffs.clear());

export function getCachedReviewParsedDiff(
  diff: string | null | undefined,
  cacheScope: string,
  resolve: MessageResolver,
  locale: string,
): ReviewParsedDiff {
  return keptDiffs.getOrParse({
    key: cacheScope,
    text: diff,
    locale,
    parse: () => buildReviewParsedDiff(diff, cacheScope, resolve),
  });
}
