import {
  createPullRequestDiffPages,
  retainPullRequestDiffPage,
  type PullRequestDiffPage,
  type WithheldFileLoad,
} from "@t3tools/client-runtime/pull-request-diff-pages";
import type { ChangeRequestTerminology } from "@t3tools/client-runtime/source-control-clients";
import type { PullRequestDiffResult } from "@t3tools/contracts/pullRequest";
import { mSource, msg, select } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import { changeRequestTermKind } from "../../lib/changeRequestTerm";
import { buildReviewParsedDiff, type ReviewParsedDiff } from "../review/reviewModel";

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

const unavailableNotice = (terminology: ChangeRequestTerminology, resolve: MessageResolver) =>
  resolve(
    msg`Some file contents are unavailable. Open the ${select(
      { term: changeRequestTermKind(terminology) },
      {
        mr: "merge request",
        cr: "change request",
        other: "pull request",
      },
    )} on its provider to see the full changes.`,
  );

export function getCachedPullRequestDiffPages(
  pages: readonly PullRequestDiffPage[],
  scope: string,
  terminology: ChangeRequestTerminology,
  resolve: MessageResolver = mSource,
  locale = "",
): ReviewParsedDiff {
  return diffPages.getCachedPages(
    pages,
    [scope, terminology.singular, pages[0]?.cursor, locale],
    scope,
    resolve,
    () => unavailableNotice(terminology, resolve),
  );
}

export function combinePullRequestDiffPages(
  pages: readonly PullRequestDiffPage[],
  cache: WeakMap<PullRequestDiffResult, ReviewParsedDiff>,
  scope: string,
  terminology: ChangeRequestTerminology,
  resolve: MessageResolver = mSource,
): ReviewParsedDiff {
  return diffPages.combinePages(pages, cache, scope, resolve, () =>
    unavailableNotice(terminology, resolve),
  );
}

export function withWithheldFiles(
  parsed: ReviewParsedDiff,
  loads: ReadonlyMap<string, WithheldFileLoad>,
  canLoad: boolean,
  scope: string,
  resolve: MessageResolver = mSource,
  locale = "",
): ReviewParsedDiff {
  return diffPages.withWithheldFiles(parsed, loads, canLoad, scope, resolve, locale);
}
