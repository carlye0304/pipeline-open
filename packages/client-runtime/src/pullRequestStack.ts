import type { PullRequestRef, PullRequestStack } from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { mSource, msg, part, plural, type M } from "gt-i18n";

/** Why a stack cannot merge through a layer; each client words it. */
export type PullRequestStackMergeBlocker =
  | "not-in-stack"
  | "no-open-layers"
  | "closed-layers"
  | "draft-layers"
  | "missing-revisions";

/** The layers a merge through `number` lands, bottom first, with the heads it pins. */
export function pullRequestStackMergeScope(stack: PullRequestStack, number: number) {
  const position = stack.layers.findIndex((layer) => layer.number === number);
  const layers = stack.layers.slice(0, position + 1).filter((layer) => layer.state !== "merged");
  const heads = layers.flatMap((layer) =>
    layer.headSha ? [{ number: layer.number, headSha: layer.headSha }] : [],
  );
  const blocker: PullRequestStackMergeBlocker | null =
    position < 0
      ? "not-in-stack"
      : stack.layers[position]?.state !== "open" || layers.length === 0
        ? "no-open-layers"
        : layers.some((layer) => layer.state !== "open")
          ? "closed-layers"
          : layers.some((layer) => layer.isDraft)
            ? "draft-layers"
            : heads.length !== layers.length
              ? "missing-revisions"
              : null;
  return { position: position + 1, layers, heads, blocker };
}

/** Saved membership supplies navigation while offline, never revisions for a merge. */
export function savedPullRequestStack(
  links: readonly ThreadPullRequestLink[],
  reference: PullRequestRef,
): PullRequestStack | null {
  const targetHost = reference.host?.toLowerCase();
  const targetRepo = reference.repository.toLowerCase();
  const latestByNumber = new Map<
    number,
    { readonly link: ThreadPullRequestLink; readonly ts: number }
  >();
  let newestLink: ThreadPullRequestLink | undefined;
  let newestTs = -Infinity;
  for (const link of links) {
    if (
      link.source === "stack-dismissed" ||
      link.host.toLowerCase() !== targetHost ||
      link.repository.toLowerCase() !== targetRepo
    ) {
      continue;
    }
    const ts = Date.parse(link.snapshot?.syncedAt ?? link.linkedAt);
    const existing = latestByNumber.get(link.number);
    if (existing === undefined || ts > existing.ts) {
      latestByNumber.set(link.number, { link, ts });
    }
    if (
      link.number === reference.number ||
      link.stack?.layers.some((layer) => layer.number === reference.number)
    ) {
      if (newestLink === undefined || ts > newestTs) {
        newestLink = link;
        newestTs = ts;
      }
    }
  }
  const newest = newestLink?.stack;
  if (!newest?.layers.some((layer) => layer.number === reference.number)) return null;
  return {
    ...newest,
    layers: newest.layers.map((layer) => {
      const snapshot = latestByNumber.get(layer.number)?.link.snapshot;
      return {
        number: layer.number,
        headBranch: layer.headBranch,
        state: layer.state,
        ...(snapshot ? { title: snapshot.title, isDraft: snapshot.isDraft } : {}),
      };
    }),
  };
}

/** The list summary describes the layer it was opened from, so another layer's route drops it. */
export function pullRequestLayerParams<Params extends { readonly initialSummary?: unknown }>(
  params: Params,
  number: number,
) {
  const { initialSummary: _, ...layer } = params;
  return { ...layer, number };
}

/** A server that merges stacks only merges one layer alone once the host said it has no stack. */
export function singlePullRequestMergeAllowed(input: {
  readonly supportsStackActions: boolean;
  readonly hasStack: boolean;
  readonly isFresh: boolean;
}) {
  return !input.supportsStackActions || (!input.hasStack && input.isFresh);
}

export function pullRequestStackMergeLabel(
  label: string,
  count: number,
  number: number,
  resolve: M = mSource,
) {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ label }}, ${{ count }} stack layer through #${{ number }}`,
        other: part`${{ label }}, ${{ count }} stack layers through #${{ number }}`,
      },
    )}`,
  );
}
