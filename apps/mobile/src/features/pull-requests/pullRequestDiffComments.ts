import {
  annotatePullRequestDiffWithLabels,
  reviewPosition,
  reviewPositionIsOldSide,
  reviewPositionLine,
} from "@t3tools/client-runtime/pull-request-diff-comments";
import type { PendingReviewComment } from "@t3tools/client-runtime/pull-request-review-drafts";
import type {
  PullRequestReviewPosition,
  PullRequestReviewThread,
} from "@t3tools/contracts/pullRequest";
import { mSource, msg, part, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { NativeReviewDiffData } from "../review/nativeReviewDiffAdapter";

export { reviewPosition };

export function discussionCommentCountLabel(count: number, resolve: MessageResolver = mSource) {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} comment`,
        other: part`${{ count }} comments`,
      },
    )}`,
  );
}

export function reviewPositionLabel(
  position: PullRequestReviewPosition,
  resolve: MessageResolver = mSource,
) {
  const line = reviewPositionLine(position);
  return reviewPositionIsOldSide(position)
    ? resolve(msg`Old line ${{ line }}`)
    : resolve(msg`Line ${{ line }}`);
}

export function annotatePullRequestDiff(
  data: NativeReviewDiffData,
  threads: readonly PullRequestReviewThread[],
  drafts: readonly PendingReviewComment[],
  headSha: string | undefined,
  resolve: MessageResolver = mSource,
): NativeReviewDiffData {
  return annotatePullRequestDiffWithLabels(data, threads, drafts, headSha, {
    discussionFallbackAuthor: resolve(msg("Discussion")),
    resolvedTag: resolve(msg({ context: "review thread state" })`Resolved`),
    threadTapToOpen: (count) =>
      resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} comment · Tap to open`,
            other: part`${{ count }} comments · Tap to open`,
          },
        )}`,
      ),
    pendingReviewTapToEdit: resolve(msg("Pending review · Tap to edit")),
  });
}
