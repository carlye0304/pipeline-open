import {
  createPullRequestDiffPages,
  retainPullRequestDiffPage,
  type PullRequestDiffPage,
  type WithheldFileLoad,
} from "@t3tools/client-runtime/pull-request-diff-pages";
import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../../i18n/messages.ts";
import { buildReviewParsedDiff, type ReviewParsedDiff } from "./reviewModel.ts";

export { retainPullRequestDiffPage, type PullRequestDiffPage, type WithheldFileLoad };

const diffPages = createPullRequestDiffPages<MessageResolver>({
  buildReviewParsedDiff,
  withheldFileNotice(load, canLoad, resolve) {
    if (load === undefined) {
      return canLoad
        ? resolve(msg("Diff too large to display. Tap to load it."))
        : resolve(msg("Diff too large to display here."));
    }
    if (load.status === "loading") return resolve(msg("Loading diff…"));
    if (load.status === "error") return resolve(msg("Couldn't load this diff. Tap to try again."));
    return resolve(msg("No text diff for this file."));
  },
});

const unavailableNotice = (resolve: MessageResolver) =>
  resolve(
    msg(
      "Some file contents are unavailable. Open the pull request on its provider to see the full changes.",
    ),
  );

export function getCachedPullRequestDiffPages(
  pages: readonly PullRequestDiffPage[],
  scope: string,
  resolve: MessageResolver = m,
  locale = "",
): ReviewParsedDiff {
  return diffPages.getCachedPages(pages, [scope, pages[0]?.cursor, locale], scope, resolve, () =>
    unavailableNotice(resolve),
  );
}

export function withWithheldFiles(
  parsed: ReviewParsedDiff,
  loads: ReadonlyMap<string, WithheldFileLoad>,
  canLoad: boolean,
  scope: string,
  resolve: MessageResolver = m,
  locale = "",
): ReviewParsedDiff {
  return diffPages.withWithheldFiles(parsed, loads, canLoad, scope, resolve, locale);
}
