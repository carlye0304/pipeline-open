import {
  PullRequestDiffStat,
  PullRequestListStatsInput,
  type PullRequestListStatsResult,
  type PullRequestRef,
} from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { persistQuery, type QueryPersistence } from "./queryPersistence.ts";

const requestKey = Schema.fromJsonString(Schema.Tuple([Schema.String, PullRequestListStatsInput]));
const statKey = (ref: PullRequestRef) =>
  JSON.stringify(["pull-request-stat", ref.projectId, ref.host ?? "", ref.repository, ref.number]);

export function persistPullRequestStats(): QueryPersistence<PullRequestListStatsResult> {
  const row = persistQuery(PullRequestDiffStat);
  return {
    load: Effect.fn("pullRequestStatsPersistence.load")(
      function* (environmentId, key) {
        const [, input] = yield* Schema.decodeEffect(requestKey)(key);
        const rows = yield* Effect.forEach(
          input.refs,
          (ref) => row.load(environmentId, statKey(ref)),
          { concurrency: "unbounded" },
        );
        const stats = rows.flatMap((value) => (Option.isSome(value) ? [value.value] : []));
        return stats.length ? Option.some({ stats }) : Option.none();
      },
      Effect.orElseSucceed(() => Option.none()),
    ),
    save: Effect.fn("pullRequestStatsPersistence.save")(
      function* (environmentId, key, result) {
        const [, input] = yield* Schema.decodeEffect(requestKey)(key);
        const refsByKey = new Map<string, Array<PullRequestRef>>();
        for (const ref of input.refs) {
          const bucketKey = `${ref.projectId}\0${ref.repository}\0${ref.number}`;
          const bucket = refsByKey.get(bucketKey);
          if (bucket === undefined) refsByKey.set(bucketKey, [ref]);
          else bucket.push(ref);
        }
        yield* Effect.forEach(
          result.stats,
          (stat) => {
            const candidates = refsByKey.get(
              `${stat.projectId}\0${stat.repository}\0${stat.number}`,
            );
            const ref = candidates?.find(
              (candidate) =>
                stat.host === undefined ||
                candidate.host === undefined ||
                candidate.host.toLowerCase() === stat.host,
            );
            return ref ? row.save(environmentId, statKey(ref), stat) : Effect.void;
          },
          { concurrency: "unbounded" },
        );
      },
      (effect, _environmentId, _key, _result) => effect.pipe(Effect.ignore),
    ),
  };
}
