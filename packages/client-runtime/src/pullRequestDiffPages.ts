import type { PullRequestDiffResult } from "@t3tools/contracts/pullRequest";

import { orderDiffFilesForReview } from "./diffFileOrder.ts";
import type { ReviewParsedDiff, ReviewRenderableFile } from "./mobileReviewModel.ts";

export interface PullRequestDiffPage {
  readonly cursor: string | null;
  readonly result: PullRequestDiffResult;
}

export type WithheldFileLoad =
  | { readonly status: "loading" | "error" }
  | { readonly status: "loaded"; readonly result: PullRequestDiffResult };

interface CachedPullRequestDiffPages {
  readonly pages: readonly PullRequestDiffPage[];
  readonly cache: WeakMap<PullRequestDiffResult, ReviewParsedDiff>;
  readonly parsed: ReviewParsedDiff;
}

/** A changed page invalidates later cursors, which belong to the previous patch. */
export function retainPullRequestDiffPage(
  pages: readonly PullRequestDiffPage[],
  cursor: string | null,
  result: PullRequestDiffResult,
): readonly PullRequestDiffPage[] {
  const index = pages.findIndex((page) => page.cursor === cursor);
  if (index === -1) return [...pages, { cursor, result }];
  const previous = pages[index]?.result;
  if (
    previous === result ||
    (previous?.patch === result.patch &&
      previous.truncated === result.truncated &&
      previous.nextCursor === result.nextCursor &&
      previous.withheldFilesReadable === result.withheldFilesReadable &&
      JSON.stringify(previous.omittedFileStats ?? []) ===
        JSON.stringify(result.omittedFileStats ?? []))
  )
    return pages;
  return [...pages.slice(0, index), { cursor, result }];
}

export function createPullRequestDiffPages<Resolve>(options: {
  readonly buildReviewParsedDiff: (
    diff: string | null | undefined,
    cacheScope: string,
    resolve: Resolve,
  ) => ReviewParsedDiff;
  readonly withheldFileNotice: (
    load: WithheldFileLoad | undefined,
    canLoad: boolean,
    resolve: Resolve,
  ) => string;
}) {
  // Keep only the latest combination per scoped first page; query results own its lifetime.
  const parsedSnapshots = new WeakMap<
    PullRequestDiffResult,
    Map<string, CachedPullRequestDiffPages>
  >();
  const withheldFileParses = new WeakMap<
    PullRequestDiffResult,
    { readonly locale: string; readonly file: ReviewRenderableFile | null }
  >();

  function combinePages(
    pages: readonly PullRequestDiffPage[],
    cache: WeakMap<PullRequestDiffResult, ReviewParsedDiff>,
    scope: string,
    resolve: Resolve,
    unavailableNotice: () => string,
  ): ReviewParsedDiff {
    const parsed = pages.map((page) => {
      const cached = cache.get(page.result);
      if (cached) return cached;
      let value = options.buildReviewParsedDiff(
        page.result.patch,
        `${scope}:${page.cursor ?? "first"}`,
        resolve,
      );
      if (value.kind === "files" && page.result.omittedFileStats?.length) {
        const omittedFileStats = new Map(
          page.result.omittedFileStats.map((stat) => [stat.path, stat]),
        );
        const files = value.files.map((file) => {
          const stat = omittedFileStats.get(file.path);
          if (!stat) return file;
          return {
            ...file,
            additions: stat.additions,
            deletions: stat.deletions,
            ...(file.rows.length === 0 ? { withheld: true } : {}),
          };
        });
        value = {
          ...value,
          files,
          additions: files.reduce((total, file) => total + file.additions, 0),
          deletions: files.reduce((total, file) => total + file.deletions, 0),
        };
      }
      cache.set(page.result, value);
      return value;
    });
    const files = orderDiffFilesForReview(
      parsed.flatMap((page) => (page.kind === "files" ? page.files : [])),
      (file) => file.path,
    );
    if (files.length === 0) return parsed[0] ?? { kind: "empty" };
    return {
      kind: "files",
      files,
      fileCount: files.length,
      additions: files.reduce((total, file) => total + file.additions, 0),
      deletions: files.reduce((total, file) => total + file.deletions, 0),
      notice:
        pages.some((page) => page.result.truncated) ||
        parsed.some(
          (page) => page.kind === "raw" || (page.kind === "files" && page.notice !== null),
        )
          ? unavailableNotice()
          : null,
    };
  }

  function getCachedPages(
    pages: readonly PullRequestDiffPage[],
    cacheKeyParts: readonly unknown[],
    scope: string,
    resolve: Resolve,
    unavailableNotice: () => string,
  ): ReviewParsedDiff {
    const first = pages[0];
    if (!first) return { kind: "empty" };
    const key = JSON.stringify(cacheKeyParts);
    let snapshots = parsedSnapshots.get(first.result);
    if (!snapshots) {
      snapshots = new Map();
      parsedSnapshots.set(first.result, snapshots);
    }
    const previous = snapshots.get(key);
    if (
      previous?.pages.length === pages.length &&
      pages.every((page, index) => {
        const cached = previous.pages[index];
        return cached?.cursor === page.cursor && cached.result === page.result;
      })
    )
      return previous.parsed;
    const cache = previous?.cache ?? new WeakMap<PullRequestDiffResult, ReviewParsedDiff>();
    const parsed = combinePages(pages, cache, scope, resolve, unavailableNotice);
    snapshots.set(key, { pages, cache, parsed });
    return parsed;
  }

  function parseWithheldFile(
    result: PullRequestDiffResult,
    scope: string,
    resolve: Resolve,
    locale: string,
  ) {
    const cached = withheldFileParses.get(result);
    if (cached?.locale === locale) return cached.file;
    const parsed = options.buildReviewParsedDiff(result.patch, scope, resolve);
    const file =
      parsed.kind === "files"
        ? (parsed.files.find((entry) => entry.rows.length > 0) ?? null)
        : null;
    withheldFileParses.set(result, { locale, file });
    return file;
  }

  function withWithheldFiles(
    parsed: ReviewParsedDiff,
    loads: ReadonlyMap<string, WithheldFileLoad>,
    canLoad: boolean,
    scope: string,
    resolve: Resolve,
    locale = "",
  ): ReviewParsedDiff {
    if (parsed.kind !== "files" || !parsed.files.some((file) => file.withheld)) return parsed;
    const files = parsed.files.map((file): ReviewRenderableFile => {
      if (!file.withheld) return file;
      const load = loads.get(file.path);
      const loaded =
        load?.status === "loaded"
          ? parseWithheldFile(load.result, `${scope}:withheld:${file.path}`, resolve, locale)
          : null;
      if (loaded !== null) return { ...loaded, id: file.id };
      return {
        ...file,
        notice: options.withheldFileNotice(load, canLoad, resolve),
        noticeTone: "warning",
        noticeActionable: canLoad && (load === undefined || load.status === "error"),
      };
    });
    return {
      ...parsed,
      files,
      additions: files.reduce((total, file) => total + file.additions, 0),
      deletions: files.reduce((total, file) => total + file.deletions, 0),
    };
  }

  return { combinePages, getCachedPages, withWithheldFiles };
}
