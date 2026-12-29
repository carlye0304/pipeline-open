import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { ReadingPathUnavailable } from "@t3tools/contracts/pipelineReadingPath";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  appendNoStoreHeader,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../../auth/http.ts";
import * as ReadingPath from "./service.ts";

const handle = Effect.fn("readingPath.handle")(function* <A>(
  endpoint: string,
  request: Effect.Effect<A, ReadingPath.ReadingPathFailure>,
) {
  yield* annotateEnvironmentRequest(endpoint);
  yield* requireEnvironmentScope(AuthFilesystemReadScope);
  yield* appendNoStoreHeader;
  return yield* request.pipe(
    Effect.catchTags({
      SqlError: (cause) => failEnvironmentInternal("internal_error", cause),
      SchemaError: (cause) => failEnvironmentInternal("internal_error", cause),
      ReadingPathSourceError: ({ code }) => Effect.fail(new ReadingPathUnavailable({ code })),
    }),
  );
});

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pipelineReadingPath",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* ReadingPath.ReadingPathService;
    return handlers
      .handle("workspace", ({ endpoint, payload }) =>
        handle(endpoint.identifier, service.workspace(payload)),
      )
      .handle("document", ({ endpoint, payload }) =>
        handle(endpoint.identifier, service.document(payload)),
      )
      .handle("inspect", ({ endpoint, payload }) =>
        handle(endpoint.identifier, service.inspect(payload)),
      )
      .handle("search", ({ endpoint, payload }) =>
        handle(endpoint.identifier, service.search(payload)),
      );
  }),
);
