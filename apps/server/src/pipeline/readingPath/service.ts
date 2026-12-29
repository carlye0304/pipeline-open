import type * as Api from "@t3tools/contracts/pipelineReadingPath";
import { makeWorkbench } from "./workbench.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import type { ReadingPathSourceError } from "./gitSource.ts";
import {
  makeReadingChain,
  type ReadingChainBuildInput,
  type ReadingChainBuildResult,
  type ReadingChainValidationError,
} from "./readingChain.ts";
import { makeTargets } from "./targets.ts";

export type ReadingPathFailure =
  | Api.ReadingPathConflict
  | Api.ReadingPathInvalid
  | ReadingPathSourceError
  | Schema.SchemaError
  | SqlError.SqlError;

type ReadingChainFailure = ReadingPathFailure | ReadingChainValidationError;

export class ReadingPathService extends Context.Service<
  ReadingPathService,
  {
    readonly workspace: (
      input: typeof Api.WorkspaceRequest.Type,
    ) => Effect.Effect<Api.WorkspaceSnapshot, ReadingPathFailure>;
    readonly document: (
      input: typeof Api.DocumentRequest.Type,
    ) => Effect.Effect<Api.WorkbenchDocument, ReadingPathFailure>;
    readonly inspect: (
      input: typeof Api.InspectRequest.Type,
    ) => Effect.Effect<Api.Inspection, ReadingPathFailure>;
    readonly search: (
      input: typeof Api.SearchRequest.Type,
    ) => Effect.Effect<typeof Api.SearchResults.Type, ReadingPathFailure>;
    readonly readingChain: (
      input: ReadingChainBuildInput,
    ) => Effect.Effect<ReadingChainBuildResult, ReadingChainFailure>;
  }
>()("t3/pipeline/readingPath/service/ReadingPathService") {}

const make = Effect.gen(function* () {
  const targets = yield* makeTargets;
  const workbench = yield* makeWorkbench(targets);
  return ReadingPathService.of({
    ...workbench,
    readingChain: makeReadingChain(targets),
  });
});

export const layer = Layer.effect(ReadingPathService, make);
