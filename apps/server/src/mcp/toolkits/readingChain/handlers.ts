import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ReadingPath from "../../../pipeline/readingPath/service.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { ReadingChainToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ReadingChainToolkit, {
  reading_chain: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { caller } = yield* loadCaller();
      if (caller === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "thread_credential_required",
          message: "reading_chain requires an active Pipeline thread session.",
        });
      }
      const readingPath = yield* ReadingPath.ReadingPathService;
      return yield* readingPath
        .readingChain({
          projectId: caller.projectId,
          threadId: caller.id,
          kind: input.kind,
          slices: input.slices,
        })
        .pipe(
          Effect.catchTags({
            ReadingChainValidationError: (error) =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: error.message,
              }),
            ReadingPathInvalid: () =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  "The calling thread's project or mounted repository could not be resolved.",
              }),
            ReadingPathConflict: () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message:
                  "The checkout changed while validating the reading chain. Re-check the files and try again.",
              }),
            ReadingPathSourceError: () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not read files from the mounted checkout.",
              }),
            SchemaError: () =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "The reading chain input could not be decoded.",
              }),
            SqlError: () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not resolve the calling thread's workspace.",
              }),
          }),
        );
    }),
  ),
});
